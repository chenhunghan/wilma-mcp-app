/**
 * `/settings`: the owner's page, behind the PIN. Shows the saved Wilma login
 * and the connected apps; disconnects an app, logs out of Wilma, or forgets
 * the login. After the PIN, a signed cookie keeps the page open for 15
 * minutes; it's SameSite=Strict and every change is a same-origin POST, so
 * another site can't press the buttons.
 */
import { Sealer } from "./crypto.js";
import { encryptionKey, pinIsDigits, vaultOf, type Env } from "./env.js";
import { escapeHtml, page } from "./html.js";
import { clientKey, pinError } from "./authorize.js";
import { logout } from "./wilma.js";

const COOKIE = "__Host-wmsettings";
const OPEN_MS = 15 * 60_000;

export async function handleSettings(request: Request, env: Env, version: string): Promise<Response> {
  const origin = new URL(request.url).origin;
  const sealer = new Sealer(() => encryptionKey(env));
  const open = await isOpen(request, sealer);
  if (request.method !== "POST") return open ? settingsPage(env, version) : pinPage(env);

  // Browsers send Origin on POST; a different one is another site's form
  const from = request.headers.get("Origin");
  if (from && from !== origin) return message("This change didn't come from this page. Open Settings again.", 403);
  const form = await request.formData();
  const action = String(form.get("action") ?? "");

  if (action === "pin") {
    const check = await vaultOf(env).checkPin(String(form.get("pin") ?? ""), await clientKey(request));
    if (!check.ok) return pinPage(env, pinError(check));
    const res = await settingsPage(env, version);
    const token = await sealer.sign(JSON.stringify({ s: "settings", exp: Date.now() + OPEN_MS }));
    res.headers.append("Set-Cookie", `${COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${OPEN_MS / 1000}`);
    return res;
  }
  if (!open) return pinPage(env, "Settings are closed (they close 15 minutes after the PIN). Enter your PIN again.");

  if (action === "lock") {
    const res = await pinPage(env);
    res.headers.append("Set-Cookie", `${COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`);
    return res;
  }
  if (action === "disconnect") {
    const grant = String(form.get("grant") ?? "");
    if (grant) await env.OAUTH_PROVIDER.revokeGrant(grant, "owner");
    return settingsPage(env, version, "Disconnected. That app has to connect again, with your PIN, to read Wilma.");
  }
  if (action === "logout") {
    const ended = await logout(env).catch(() => false);
    return settingsPage(env, version, ended ? "Logged out of Wilma. The next question in your assistant logs in again." : "There was no Wilma session to end.");
  }
  if (action === "forget") {
    if (form.get("confirm") !== "yes") return settingsPage(env, version, undefined, "Tick the box to confirm.");
    await logout(env).catch(() => false);
    await vaultOf(env).clearLogin();
    return settingsPage(env, version, "The Wilma login is deleted from this server. Your assistants will ask you to log in again.");
  }
  return settingsPage(env, version);
}

async function isOpen(request: Request, sealer: Sealer): Promise<boolean> {
  const token = cookie(request, COOKIE);
  if (!token) return false;
  const payload = await sealer.verify(token);
  if (!payload) return false;
  try {
    const claim = JSON.parse(payload) as { s?: unknown; exp?: unknown };
    return claim.s === "settings" && typeof claim.exp === "number" && claim.exp > Date.now();
  } catch {
    return false;
  }
}

function pinPage(env: Env, error?: string): Response {
  return page({
    referrerPolicy: "same-origin",
    title: "Settings",
    status: error ? 400 : 200,
    body: `<h1>Settings</h1>${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ""}
<form method="post" action="/settings"><input type="hidden" name="action" value="pin">
<label for="pin">PIN</label>
<input id="pin" name="pin" class="pin" type="password" ${pinIsDigits(env) ? `inputmode="numeric" pattern="[0-9]*"` : ""} autocomplete="off" data-1p-ignore data-lpignore="true" required autofocus>
<p class="muted">The PIN you set for this wilma-mcp-app (OWNER_PIN in Cloudflare).</p>
<button type="submit">Open settings</button></form>`,
  });
}

async function settingsPage(env: Env, version: string, notice?: string, error?: string): Promise<Response> {
  const vault = vaultOf(env);
  const [info, unreadable, apps] = await Promise.all([vault.loginInfo(), vault.loginUnreadable(), connectedApps(env)]);
  const button = (action: string, label: string, extra = "", cls = "small") =>
    `<form method="post" action="/settings"><input type="hidden" name="action" value="${action}">${extra}<button type="submit" class="${cls}">${label}</button></form>`;

  const login = info
    ? `<div class="box"><p><strong>${escapeHtml(info.label ?? info.baseUrl)}</strong><br><span class="muted">${escapeHtml(info.baseUrl.replace(/^https:\/\//, ""))} · ${escapeHtml(info.username)}</span></p>
<p class="muted">Two-step verification: ${info.twoStep === "key" ? "codes made from the saved authenticator key" : info.twoStep === "code" ? "a code is asked through a sign-in link when needed" : "not used"}. Saved ${escapeHtml(day(info.savedAt))}.</p>
<div class="row">${button("logout", "Log out of Wilma", "", "small secondary")}</div>
<p class="muted" style="margin-top:10px">Log out ends this server's Wilma session (Wilma allows one per account), so you can use Wilma in the browser or the app. The login stays saved.</p>
<details><summary>Forget the Wilma login</summary>
<p class="muted" style="margin-top:8px">Deletes the username, password and any authenticator key from this server. Assistants stay connected but ask you to log in to Wilma again.</p>
${button("forget", "Forget the login", `<label class="muted" style="font-weight:400"><input type="checkbox" name="confirm" value="yes" style="width:auto"> Yes, delete it</label>`)}
</details></div>`
    : `<div class="box"><p>${unreadable ? "A Wilma login is saved but can't be opened: this server's TOKEN_ENCRYPTION_KEY changed. Put the old key back, or log in again from your assistant." : "No Wilma login is saved. Your assistant gives you a sign-in link when you ask about school."}</p>${unreadable ? `<details><summary>Forget the Wilma login</summary>${button("forget", "Forget the login", `<label class="muted" style="font-weight:400"><input type="checkbox" name="confirm" value="yes" style="width:auto"> Yes, delete it</label>`)}</details>` : ""}</div>`;

  const list = apps.length
    ? apps
        .map(
          (a) => `<div class="item"><div class="grow"><strong>${escapeHtml(a.name)}</strong><br><span class="muted">${escapeHtml(a.host)} · connected ${escapeHtml(day(a.createdAt))}</span></div>${button("disconnect", "Disconnect", `<input type="hidden" name="grant" value="${escapeHtml(a.grant)}">`, "small secondary")}</div>`,
        )
        .join("")
    : `<p class="muted">No apps are connected.</p>`;

  return page({
    referrerPolicy: "same-origin",
    title: "Settings",
    body: `<h1>Settings</h1>${notice ? `<p class="ok" role="status">${escapeHtml(notice)}</p>` : ""}${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ""}
<h2>Wilma login</h2>${login}
<h2>Connected apps</h2>${list}
<p class="muted" style="margin-top:14px">An app you don't recognise? Disconnect it, then change OWNER_PIN in the Cloudflare dashboard.</p>
${button("lock", "Close settings", "", "secondary")}
<p class="muted" style="margin-top:14px">wilma-mcp-app ${escapeHtml(version)}</p>`,
  });
}

interface App {
  grant: string;
  name: string;
  host: string;
  createdAt: number;
}

async function connectedApps(env: Env): Promise<App[]> {
  const apps: App[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.OAUTH_PROVIDER.listUserGrants("owner", { limit: 100, ...(cursor && { cursor }) });
    for (const g of page.items) {
      const client = await env.OAUTH_PROVIDER.lookupClient(g.clientId).catch(() => null);
      const redirect = g.redirectUri ?? client?.redirectUris[0];
      apps.push({
        grant: g.id,
        name: client?.clientName ?? hostOf(g.clientId) ?? "An app without a name",
        host: (redirect && hostOf(redirect)) ?? "unknown address",
        createdAt: g.createdAt,
      });
    }
    cursor = page.cursor;
  } while (cursor && apps.length < 500);
  return apps.sort((a, b) => b.createdAt - a.createdAt);
}

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).host;
  } catch {
    return undefined;
  }
}

/** A date from milliseconds or seconds since 1970. */
function day(t: number): string {
  return new Date(t < 1e12 ? t * 1000 : t).toISOString().slice(0, 10);
}

function message(text: string, status: number): Response {
  return page({
    referrerPolicy: "same-origin",
    title: "Settings",
    status,
    body: `<h1>Settings</h1><p>${escapeHtml(text)}</p><p><a href="/settings">Open Settings</a></p>`,
  });
}

function cookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}
