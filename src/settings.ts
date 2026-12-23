/**
 * `/settings`: the owner's pages, behind the PIN: a short list (the Wilma
 * login and, on Cloudflare, the connected assistants), where each line opens
 * one question at `?show=…`. After the PIN, a signed cookie keeps them open
 * for 15 minutes; it's SameSite=Strict and every change is a same-origin
 * POST, so another site can't press the buttons.
 */
import { readCookie, setCookie } from "./cookies.js";
import { Sealer } from "./crypto.js";
import { encryptionKey, ownerPin, vaultOf, type Env } from "./env.js";
import { assistantAt } from "./assistants.js";
import { TICK, ask, escapeHtml, page, pick, pinField, takesLong, type PageOptions } from "./html.js";
import { DISCLAIMER } from "./landing.js";
import { clientKey, forgotPin, pinError, signInAgain } from "./signin.js";
import { pinFingerprint, type PinResult } from "./vault.js";
import { logout } from "./wilma.js";

const COOKIE = "wmsettings";
const OPEN_MS = 15 * 60_000;

export interface SettingsDeps {
  /** Keeps the Worker running for this after its answer: ctx.waitUntil */
  after?: (work: Promise<unknown>) => void;
  wait?: (ms: number) => Promise<void>;
}

export async function handleSettings(request: Request, env: Env, version: string, deps: SettingsDeps = {}): Promise<Response> {
  const origin = new URL(request.url).origin;
  const sealer = new Sealer(() => encryptionKey(env));
  const vault = vaultOf(env);
  // The PIN in env is the current one as soon as it changes; the vault learns it only at its next PIN check
  const pin = ownerPin(env);
  const pinMark = pin ? await pinFingerprint(sealer, pin) : null;
  const open = pinMark !== null && (await isOpen(request, env, sealer, await vault.settingsEpoch(), pinMark));
  if (request.method !== "POST") return open ? show(request, env, version) : pinPage(env);

  if (!sameOrigin(request, origin)) return startOver(403);
  const form = await request.formData().catch(() => null);
  if (!form) return startOver(400);
  const action = String(form.get("action") ?? "");

  if (action === "pin") {
    const check = await vault.checkPin(String(form.get("pin") ?? ""), await clientKey(request));
    if (!check.ok) return pinPage(env, pinError(check), check.reason);
    const res = await home(env, version);
    const token = await sealer.sign(JSON.stringify({ t: "settings", e: await vault.settingsEpoch(), p: pinMark, exp: Date.now() + OPEN_MS }));
    res.headers.append("Set-Cookie", setCookie(env, COOKIE, token, OPEN_MS / 1000));
    return res;
  }
  if (!open) return pinPage(env, "Settings closed after 15 minutes. Enter your PIN again.");

  if (action === "lock") {
    // Closes every open Settings page, not just this browser's
    await vault.bumpSettingsEpoch();
    const res = settingsPage({ title: "Settings are closed", body: `<p>You can close this page.</p>` });
    res.headers.append("Set-Cookie", setCookie(env, COOKIE, "", 0));
    return res;
  }
  if (action === "disconnect" && !env.LOCAL) {
    const grant = String(form.get("grant") ?? "");
    const app = /^[\w-]{1,128}$/.test(grant) ? (await connectedApps(env)).find((a) => a.grant === grant) : undefined;
    if (!app) return assistants(env);
    await disconnect(env, grant, deps);
    return settingsPage({
      above: TICK,
      title: `${app.name} is disconnected`,
      body: `<div class="end"><a class="go" href="/settings">Back to Settings</a>${ask("Didn't know this one?", `Then change your PIN too. ${CHANGE_PIN}`)}</div>`,
    });
  }
  if (action === "login") return signInAgain(env);
  if (action === "logout") {
    try {
      await logout(env);
    } catch {
      // The session is kept, so it can be tried again
      return login(env, "Wilma can't be reached. Try again in a few minutes.");
    }
    return done("You can use Wilma in the browser now", "The next question in your assistant logs in again.");
  }
  if (action === "forget") {
    await logout(env).catch(() => false);
    await vault.forgetLogin();
    return done("Your Wilma login is deleted", "Your assistants ask you to log in again when they need it.");
  }
  return home(env, version);
}

const CHANGE_PIN = `In <a href="https://dash.cloudflare.com" target="_blank" rel="noopener">Cloudflare</a>, open this Worker, then <b>Settings</b> and <b>Variables and Secrets</b>. Change <b>OWNER_PIN</b>.`;

/**
 * Browsers send Origin on a POST; a different or "null" one is another site's
 * form. Without Origin, only a browser's own word that it's same-origin.
 */
export function sameOrigin(request: Request, origin: string): boolean {
  const from = request.headers.get("Origin");
  if (from !== null) return from === origin;
  return request.headers.get("Sec-Fetch-Site") === "same-origin";
}

/** The wait before revoking again: a refresh that raced the first revoke has written its grant back by then. */
export const REVOKE_AGAIN_MS = 2_000;

/**
 * Refused by /mcp and /token first, so it's disconnected from then on, then
 * revoked twice. A token refresh racing the revoke can still write the grant
 * back in the OAuth library; it stays refused, and the list leaves it out.
 * So the second time only tidies up, and nobody waits for it: it comes after
 * the answer, and nothing is lost when it fails or never runs.
 */
export async function disconnect(
  env: Env,
  grant: string,
  { after = () => {}, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }: SettingsDeps = {},
): Promise<void> {
  const revoke = () => env.OAUTH_PROVIDER.revokeGrant(grant, "owner");
  await vaultOf(env).markGrantRevoked(grant);
  await revoke();
  after(wait(REVOKE_AGAIN_MS).then(revoke).catch(() => undefined));
}

async function isOpen(request: Request, env: Env, sealer: Sealer, epoch: number, pinMark: string): Promise<boolean> {
  const token = readCookie(request, env, COOKIE);
  if (!token) return false;
  const payload = await sealer.verify(token);
  if (!payload) return false;
  try {
    const claim = JSON.parse(payload) as { t?: unknown; e?: unknown; p?: unknown; exp?: unknown };
    return claim.t === "settings" && claim.e === epoch && claim.p === pinMark && typeof claim.exp === "number" && claim.exp > Date.now();
  } catch {
    return false;
  }
}

/** The Origin check needs the referrer policy: with the default, browsers post "null". */
const settingsPage = (o: PageOptions) => page({ referrerPolicy: "same-origin", ...o });

const button = (action: string, label: string, cls: "go" | "quiet", hidden = "", busy = "") =>
  `<form method="post" action="/settings"><input type="hidden" name="action" value="${action}">${hidden}<button class="${cls}"${busy}>${label}</button></form>`;

/** Both end the session in Wilma first */
const LOGS_OUT = takesLong("Logging out…", "Still logging out. It's taking longer than usual.");
const DELETES = takesLong("Deleting…", "Still deleting. It's taking longer than usual.");

/** `refused`: why the PIN wasn't taken. Then the way to a new one is there, also while every PIN is refused. */
function pinPage(env: Env, error?: string, refused?: Exclude<PinResult, { ok: true }>["reason"]): Response {
  return settingsPage({
    title: "Enter your PIN",
    error,
    status: error ? 400 : 200,
    body: `<p>Then you can change your settings.</p>
<form method="post" action="/settings"><input type="hidden" name="action" value="pin"><div class="fields">${pinField({ wrong: refused === "wrong" })}</div>
<div class="end"><button class="go">Next</button>${refused ? forgotPin(env) : ""}</div></form>`,
  });
}

function show(request: Request, env: Env, version: string): Promise<Response> {
  const { searchParams } = new URL(request.url);
  switch (searchParams.get("show")) {
    case "login":
      return login(env);
    case "delete":
      return Promise.resolve(
        settingsPage({
          title: "Delete your Wilma login?",
          body: `<p>Your assistants can't read Wilma until you log in again.</p><div class="end">${button("forget", "Delete", "go", "", DELETES)}<a class="quiet" href="/settings?show=login">Keep it</a></div>`,
        }),
      );
    case "assistants":
      return env.LOCAL ? home(env, version) : assistants(env, searchParams.get("id") ?? undefined);
    default:
      return home(env, version);
  }
}

async function home(env: Env, version: string): Promise<Response> {
  const vault = vaultOf(env);
  const [info, unreadable, apps] = await Promise.all([vault.loginInfo(), vault.loginUnreadable(), env.LOCAL ? null : connectedApps(env)]);
  const names = [...new Set((apps ?? []).map((a) => a.name))].join(", ");
  return settingsPage({
    title: "Settings",
    body: `<div class="fields">${pick("Wilma login", info ? (info.label ?? info.baseUrl) : unreadable ? "Needs your attention" : "Not logged in", { href: "/settings?show=login" })}${
      apps ? pick("Assistants", names || "None yet", { href: "/settings?show=assistants" }) : ""
    }</div>
<div class="end">${button("lock", "Close settings", "quiet")}${ask("Who made this?", `${DISCLAIMER} Version ${escapeHtml(version)}.`)}</div>`,
  });
}

async function login(env: Env, error?: string): Promise<Response> {
  const vault = vaultOf(env);
  const [info, unreadable] = await Promise.all([vault.loginInfo(), vault.loginUnreadable()]);
  const back = `<a class="quiet" href="/settings">Back</a>`;
  if (!info) {
    return settingsPage({
      title: unreadable ? "Your Wilma login can't be opened" : "You're not logged in to Wilma",
      body: `${unreadable ? `<p>Log in again to repair it.</p>` : ""}<div class="end">${button("login", "Log in to Wilma", "go")}${
        unreadable
          ? `${ask("What happened?", "This server's <b>TOKEN_ENCRYPTION_KEY</b> in Cloudflare changed. Putting the old one back also repairs it.")}<a class="quiet" href="/settings?show=delete">Delete it</a>`
          : ""
      }${back}</div>`,
    });
  }
  const line = (action: string, label: string, small: string, attributes = "") =>
    `<form method="post" action="/settings">${pick(label, small, { name: "action", value: action, attributes })}</form>`;
  return settingsPage({
    title: "Your Wilma login",
    error,
    status: error ? 400 : 200,
    body: `<p>${escapeHtml(info.username)}, ${escapeHtml(info.label ?? info.baseUrl)}</p>
<div class="fields">${line("login", "Log in again", "New password or another account")}${line("logout", "Log out for now", "To use Wilma in the browser", LOGS_OUT)}${pick("Delete it", undefined, { href: "/settings?show=delete" })}</div>
<div class="end">${back}</div>`,
  });
}

async function assistants(env: Env, id?: string): Promise<Response> {
  const apps = await connectedApps(env);
  const app = apps.find((a) => a.grant === id);
  if (app) {
    return settingsPage({
      title: `Disconnect ${app.name}?`,
      body: `<p>It can't read your Wilma any more. You can connect it again.</p>${app.known ? "" : `<p>It goes back to ${escapeHtml(app.host)}.</p>`}
<div class="end">${button("disconnect", "Disconnect", "go", `<input type="hidden" name="grant" value="${escapeHtml(app.grant)}">`)}<a class="quiet" href="/settings?show=assistants">Keep it</a></div>`,
    });
  }
  return settingsPage({
    title: apps.length ? "Who can read your Wilma?" : "No assistant is connected",
    body: `${apps.length ? `<div class="fields">${apps.map((a) => pick(a.name, `Since ${day(a.createdAt)}`, { href: `/settings?show=assistants&id=${encodeURIComponent(a.grant)}` })).join("")}</div>` : ""}
<div class="end">${apps.length ? "" : `<a class="go" href="/">Connect one</a>`}<a class="quiet" href="/settings">Back</a></div>`,
  });
}

function done(title: string, text: string): Response {
  return settingsPage({ above: TICK, title, body: `<p>${text}</p><div class="end"><a class="go" href="/settings">Back to Settings</a></div>` });
}

interface App {
  grant: string;
  name: string;
  host: string;
  /** The name is one we know its address by, not what it calls itself */
  known: boolean;
  createdAt: number;
}

async function connectedApps(env: Env): Promise<App[]> {
  const grants: Awaited<ReturnType<Env["OAUTH_PROVIDER"]["listUserGrants"]>>["items"] = [];
  let cursor: string | undefined;
  do {
    const page = await env.OAUTH_PROVIDER.listUserGrants("owner", { limit: 100, ...(cursor && { cursor }) });
    grants.push(...page.items);
    cursor = page.cursor;
  } while (cursor && grants.length < 500);
  // A disconnected app's grant that a racing refresh wrote back: refused anyway, so not listed, and revoked again
  const vault = vaultOf(env);
  const revoked = await Promise.all(grants.map((g) => vault.grantRevoked(g.id)));
  await Promise.all(grants.filter((_, i) => revoked[i]).map((g) => env.OAUTH_PROVIDER.revokeGrant(g.id, "owner").catch(() => undefined)));
  const apps = await Promise.all(
    grants.filter((_, i) => !revoked[i]).map(async (g): Promise<App> => {
      // A client metadata document's id is its URL: that host is verified, the name in it isn't
      const cimd = g.clientId.startsWith("https://");
      const client = cimd ? null : await env.OAUTH_PROVIDER.lookupClient(g.clientId).catch(() => null);
      const redirect = g.redirectUri ?? client?.redirectUris[0];
      const assistant = redirect ? assistantAt(redirect) : undefined;
      return {
        grant: g.id,
        name: assistant ?? ((cimd ? hostOf(g.clientId) : client?.clientName) || "An app without a name").slice(0, 60),
        host: (redirect && hostOf(redirect)) ?? "an unknown address",
        known: assistant !== undefined,
        createdAt: g.createdAt,
      };
    }),
  );
  return apps.sort((a, b) => b.createdAt - a.createdAt);
}

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).host;
  } catch {
    return undefined;
  }
}

/** "3 December 2026", from milliseconds or seconds since 1970. */
function day(t: number): string {
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "Europe/Helsinki" }).format(t < 1e12 ? t * 1000 : t);
}

function startOver(status: number): Response {
  return settingsPage({ title: "Let's start again", status, body: `<p>Nothing was changed.</p><div class="end"><a class="go" href="/settings">Open Settings</a></div>` });
}
