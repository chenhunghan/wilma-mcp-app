/**
 * The sign-in pages: `/authorize` (PIN, then Wilma, skipped when a login
 * is saved) and `/signin?t=…` (from a one-time link: the Wilma step, after
 * the PIN when a login is saved, so a leaked link can't be used to guess the
 * saved account's password).
 * The Wilma login runs here in the fetch handler, never in the vault, because
 * only the fetch handler is placed in Finland.
 */
import {
  APIError,
  AuthenticationError,
  LoginBlockedError,
  type WilmaClient,
} from "@wilm-ai/wilma-client/core";
import { AuthorizationError, type AuthRequest } from "@cloudflare/workers-oauth-provider";
import { Sealer, ipNetwork, randomId } from "./crypto.js";
import { encryptionKey, pinIsDigits, vaultOf, type Env } from "./env.js";
import { escapeHtml, page } from "./html.js";
import { checkSignInLink } from "./signin-link.js";
import { findTenant, tenantNamed, tenantOptions } from "./tenants.js";
import { decodeSetupKey, totpCode } from "./totp.js";
import { outsideFinland } from "./transport.js";
import { LIMITS, type PinResult, type SignInTransaction } from "./vault.js";
import { normalizeTenantUrl, resolveTenant, searchTenants } from "./vendor/wilmai/tenant-search.js";
import { tryLogin } from "./wilma.js";

const COOKIE = "__Host-wm-";

/** Sign-ins one IP may start per 15 minutes: plenty for a person, little for a script. */
const STARTS_PER_IP = 20;

/**
 * Where chat apps send people back to, whole: a host alone would also cover
 * other callbacks there that anyone can set up (a custom GPT's, for one).
 * Anything else gets a warning.
 */
const KNOWN_REDIRECTS = [
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
  "https://chatgpt.com/connector_platform_oauth_redirect",
  "https://agent.meta.ai/api/hatch/oauth/callback",
];

const SIGN_IN_EXPIRED =
  "This sign-in page timed out (15 minutes) or was opened in another browser. Go back to your chat app and connect again.";

export async function handleAuthorize(request: Request, env: Env): Promise<Response> {
  if (request.method === "POST") return continueSignIn(request, env);
  // Before parsing: a client metadata URL makes the provider fetch it
  const limited = await limitStarts(request, env);
  if (limited) return limited;
  let authRequest: AuthRequest;
  try {
    authRequest = await env.OAUTH_PROVIDER.parseAuthRequest(request);
  } catch (err) {
    // Errors go back to a chat app we know or to the user's own computer; any
    // other registered address would make this server an open redirect
    if (err instanceof AuthorizationError && err.redirectTo && trustedRedirect(err.redirectUri ?? "")) {
      return Response.redirect(err.redirectTo, 302);
    }
    return errorPage("This connection request isn't valid. Start again from your chat app.", 400);
  }
  const consent = await env.OAUTH_PROVIDER.describeConsent(authRequest);
  return startSignIn(request, env, {
    kind: "authorize",
    authRequest,
    client: {
      // A registered client's name is whatever it said: only a CIMD domain is verified
      name: consent.clientDomain ?? consent.clientName,
      verified: consent.clientDomain !== undefined,
      host: consent.redirectHost,
      known: !consent.redirectIsLoopback && KNOWN_REDIRECTS.includes(authRequest.redirectUri),
    },
    stage: "pin",
    pinDigits: pinIsDigits(env),
  });
}

export async function handleSignInLink(request: Request, env: Env): Promise<Response> {
  if (request.method === "POST") return continueSignIn(request, env);
  const limited = await limitStarts(request, env);
  if (limited) return limited;
  const token = new URL(request.url).searchParams.get("t") ?? "";
  const sealer = new Sealer(() => encryptionKey(env));
  // Opening the link doesn't use it up (previews, reloads): signing in does
  const link = await checkSignInLink(vaultOf(env), sealer, token);
  if (!link) return linkUsedPage();
  // A link renews the saved login: same Wilma, same username, after the PIN
  const info = await vaultOf(env).loginInfo();
  return startSignIn(request, env, {
    kind: "signin",
    stage: info ? "pin" : "wilma",
    ...(info && { pinDigits: pinIsDigits(env) }),
    linkNonce: link.nonce,
    ...(info && {
      school: { url: info.baseUrl, name: info.label ?? info.baseUrl },
      username: info.username,
    }),
  });
}

/**
 * A registered address that errors may go back to: a chat app's callback we
 * know, whole, as on the consent page, or a loopback address (an app on the
 * user's own computer), as the OAuth library counts them.
 */
export function trustedRedirect(redirectUri: string): boolean {
  if (KNOWN_REDIRECTS.includes(redirectUri)) return true;
  let u: URL;
  try {
    u = new URL(redirectUri);
  } catch {
    return false;
  }
  return /^https?:$/.test(u.protocol) && /^(localhost|127(\.\d+){3}|\[::1\])$/.test(u.hostname);
}

async function limitStarts(request: Request, env: Env): Promise<Response | null> {
  const limit = await vaultOf(env).rateLimit(`start:${await clientKey(request)}`, STARTS_PER_IP, LIMITS.signInMs);
  return limit.ok ? null : tooManyPage(limit.retryAfterMs);
}

/** The cookie that binds a sign-in to this browser; set again on every step, as the sign-in's expiry moves. */
function bindCookie(id: string, secret: string): string {
  return `${COOKIE}${id}=${secret}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${LIMITS.signInMs / 1000}`;
}

async function startSignIn(
  request: Request,
  env: Env,
  start: Omit<SignInTransaction, "browser">,
): Promise<Response> {
  const id = randomId();
  const secret = randomId();
  const tx: SignInTransaction = { ...start, browser: await sha256Hex(secret) };
  await vaultOf(env).putSignIn(id, tx);
  const res = render(id, tx);
  res.headers.append("Set-Cookie", bindCookie(id, secret));
  return res;
}

async function continueSignIn(request: Request, env: Env): Promise<Response> {
  const form = await request.formData().catch(() => null);
  if (!form) return errorPage("That request isn't a form from this page.", 400);
  const id = String(form.get("tx") ?? "");
  const tx = /^[\w-]{10,40}$/.test(id) ? await vaultOf(env).getSignIn(id) : null;
  const secret = cookie(request, `${COOKIE}${id}`);
  const refused = !tx
    ? "no-sign-in"
    : !secret
      ? "no-cookie"
      : (await sha256Hex(secret)) !== tx.browser
        ? "other-cookie"
        : null;
  if (refused || !tx || !secret) {
    // Which check failed and how many sign-in cookies came, never their values: visible in `wrangler tail`
    const sent = (request.headers.get("Cookie") ?? "").split(";").filter((c) => c.trim().startsWith(COOKIE)).length;
    console.log(`sign-in refused: ${refused}; sign-in cookies sent: ${sent}`);
    return errorPage(`${SIGN_IN_EXPIRED} (Reason: ${refused ?? "no-sign-in"}.)`, 400);
  }
  const res = await signInStep(request, env, form, id, tx);
  // The last step clears the cookie; every other one renews it
  if (!res.headers.has("Set-Cookie")) res.headers.append("Set-Cookie", bindCookie(id, secret));
  return res;
}

/**
 * Saves a step and shows it. If another request moved the sign-in on since this
 * one loaded it (at `loaded`), nothing is saved and the page shows where the
 * sign-in is now; `error` too, if it's about that same step.
 */
async function showStep(
  env: Env,
  id: string,
  tx: SignInTransaction,
  loaded: SignInTransaction["stage"],
  error?: string,
): Promise<Response> {
  const vault = vaultOf(env);
  if (await vault.updateSignIn(id, tx, loaded)) return render(id, tx, error);
  const current = await vault.getSignIn(id);
  return current ? render(id, current, current.stage === tx.stage ? error : undefined) : endedPage(tx);
}

async function signInStep(
  request: Request,
  env: Env,
  form: FormData,
  id: string,
  tx: SignInTransaction,
): Promise<Response> {
  const vault = vaultOf(env);
  // Another tab or an earlier click used the link. That click may still be
  // saving this sign-in's login, so the sign-in is left to it.
  if (tx.linkNonce && !(await vault.peekLinkNonce(tx.linkNonce))) return linkUsedPage();
  // An earlier step's form, sent again: show the step it's at. "Which Wilma?"
  // sent again would log in to the one picked before, not the one picked now.
  if ((tx.stage === "wilma" && !form.has("school")) || (tx.stage === "mfa" && !form.has("code"))) return render(id, tx);
  const loaded = tx.stage;

  if (tx.stage === "pin") {
    const check = await vault.checkPin(String(form.get("pin") ?? ""), await clientKey(request));
    if (!check.ok) return showStep(env, id, tx, loaded, pinError(check));
    // Already logged in to Wilma (e.g. connecting a second app): done, unless
    // the owner asked to log in again (another account, a new password). A
    // sign-in link is for logging in again, so it always goes on.
    const info = await vault.loginInfo();
    if (tx.kind === "authorize" && info && form.get("relogin") !== "yes") return finish(env, id, tx);
    tx.stage = "wilma";
    if (info) {
      tx.school = { url: info.baseUrl, name: info.label ?? info.baseUrl };
      tx.username = info.username;
    }
    return showStep(env, id, tx, loaded);
  }

  if (tx.stage === "wilma" || tx.stage === "school") {
    const username = String(form.get("username") ?? tx.username ?? "").trim();
    const password = String(form.get("password") ?? "");
    tx.username = username;
    // The Wilma: a choice from the list, a new search, or the one already picked
    const picked = String(form.get("choice") ?? "");
    const query = String(form.get("school") ?? "").trim();
    if (tx.stage === "school" && picked) {
      const choice = tx.choices?.find((c) => c.url === picked);
      if (choice) tx.school = choice;
    } else if (query && query !== tx.school?.name && query !== tx.school?.url) {
      const resolved = await resolveSchool(query);
      if ("error" in resolved) {
        tx.stage = "wilma";
        delete tx.school;
        return showStep(env, id, tx, loaded, resolved.error);
      }
      if ("choices" in resolved) {
        tx.stage = "school";
        tx.choices = resolved.choices;
        delete tx.school;
        return showStep(env, id, tx, loaded);
      }
      tx.school = resolved.school;
    }
    if (!tx.school) return render(id, tx, "Pick your school's Wilma.");
    if (!username || !password) return render(id, tx, "Enter your Wilma username and password.");
    // A one-time link renews the saved login; another account needs the PIN
    const saved = tx.kind === "signin" ? await vault.loginInfo() : null;
    if (saved && (saved.baseUrl !== tx.school.url || foldName(saved.username) !== foldName(username))) {
      return render(
        id,
        tx,
        `This server is connected to ${saved.label ?? saved.baseUrl} as ${saved.username}. To use another Wilma account, connect again from your chat app and tick "Log in to Wilma again" under the PIN.`,
      );
    }
    // Wilma gets the saved spelling, not a look-alike that folds to it
    if (saved) tx.username = saved.username;
    delete tx.choices;
    tx.stage = "wilma";
    return attemptLogin(env, id, tx, loaded, password);
  }

  // stage "mfa": the code, or the setup key that makes codes
  const key = String(form.get("setup_key") ?? "").trim();
  const typed = String(form.get("code") ?? "").replace(/\s/g, "");
  if (key && !decodeSetupKey(key)) {
    return render(id, tx, "That setup key isn't valid. It's the letters and digits shown when you set up the authenticator app (not the 6-digit code).");
  }
  if (!key && !/^\d{6}$/.test(typed)) return render(id, tx, "Enter the 6-digit code from your authenticator app.");
  return attemptLogin(env, id, tx, loaded, tx.password ?? "", key || undefined, typed);
}

/** One Wilma login from the page, reserved against the limits before it's made. */
async function attemptLogin(
  env: Env,
  id: string,
  tx: SignInTransaction,
  loaded: SignInTransaction["stage"],
  password: string,
  setupKey?: string,
  code?: string,
): Promise<Response> {
  const vault = vaultOf(env);
  const turn = await vault.reserveWilmaLogin(id, tx.linkNonce);
  if (!turn.ok) {
    if (turn.scope === "server") {
      return showStep(
        env,
        id,
        tx,
        loaded,
        `Too many Wilma logins from this server lately. Try again in ${Math.ceil(turn.retryAfterMs / 60_000)} minutes.`,
      );
    }
    // Refused, not ended: a login made before this one may still finish the
    // sign-in. A link's count outlasts the link, so there's no sixth try.
    return errorPage(
      tx.kind === "signin"
        ? "Too many attempts. Go back to your chat and ask again: you get a new sign-in link if you still need one."
        : "Too many attempts. Go back to your chat app and connect again.",
      429,
    );
  }
  const school = tx.school!;
  const profile = { baseUrl: school.url, username: tx.username ?? "", password };
  const inMfa = tx.stage === "mfa";
  let client: WilmaClient;
  try {
    const result = await tryLogin(
      env,
      profile,
      inMfa ? async () => (setupKey ? totpCode(setupKey) : (code ?? "")) : undefined,
    );
    if (result.status === "code_needed") {
      tx.stage = "mfa";
      // The login with the code needs the password again; the transaction is sealed and expires
      tx.password = password;
      return showStep(env, id, tx, loaded);
    }
    client = result.client;
  } catch (err) {
    return showStep(env, id, tx, loaded, loginError(err, inMfa, !!setupKey));
  }
  // The link is used up before anything is saved: of two sign-ins it opened, or
  // two clicks on one, that reach this point together, one saves and the other
  // stops, leaving the sign-in to the one that saves
  if (tx.linkNonce && !(await vault.consumeLinkNonce(tx.linkNonce))) return linkUsedPage();

  const saved = await vault.saveLoginFor(
    id,
    {
      baseUrl: school.url,
      ...(school.name !== school.url && { label: school.name }),
      username: profile.username,
      password,
      ...(setupKey && { totpSecret: setupKey.toUpperCase().replace(/[\s-]/g, "") }),
    },
    client.exportSession(),
    inMfa,
  );
  if (!saved) return endedPage(tx);
  return finish(env, id, tx, true);
}

function loginError(err: unknown, inMfa: boolean, withKey: boolean): string {
  const away = outsideFinland(err);
  if (away) return away.message;
  if (err instanceof LoginBlockedError) {
    return `${err.message}. This Wilma refused the server's network before your password was sent.`;
  }
  if (err instanceof AuthenticationError) {
    if (inMfa) {
      return withKey
        ? "Wilma didn't accept the code made from that setup key. Check the key, or enter a code instead."
        : "Wilma didn't accept that code. Wait for the next one in your authenticator app and try again.";
    }
    return "Wilma didn't accept that username and password.";
  }
  if (err instanceof APIError) return err.message;
  return `Couldn't reach Wilma: ${err instanceof Error ? err.message : String(err)}`;
}

type Resolved =
  | { school: { url: string; name: string } }
  | { choices: { url: string; name: string }[] }
  | { error: string };

/**
 * A Wilma from the list (by name), a Wilma address, or a city or school name
 * to look up. Addresses must be on inschool.fi, where every listed Wilma is:
 * the password is sent there.
 */
async function resolveSchool(query: string): Promise<Resolved> {
  const named = tenantNamed(query);
  if (named) return { school: { url: named.url, name: named.name } };
  if (/^https?:\/\//i.test(query) || /\.inschool\.fi\/?$/i.test(query)) {
    let host: string;
    try {
      host = new URL(/^https?:\/\//i.test(query) ? query : `https://${query}`).hostname.toLowerCase();
    } catch {
      return { error: "That isn't a Wilma address." };
    }
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.inschool\.fi$/.test(host)) {
      return { error: "That isn't a Wilma address. Wilma addresses end in .inschool.fi." };
    }
    const url = normalizeTenantUrl(`https://${host}`);
    return { school: { url, name: findTenant(url)?.name ?? url } };
  }
  try {
    const t = await resolveTenant(query);
    return { school: { url: t.url, name: t.name } };
  } catch {
    const found = await searchTenants(query, 8);
    if (!found.length) {
      return { error: `No Wilma found for "${query}". Many schools use their city's Wilma: try the city or municipality the school is in.` };
    }
    return { choices: found.map((t) => ({ url: t.url, name: t.name })) };
  }
}

/** `claimed`: saveLoginFor already finished (deleted) the sign-in for this request. */
async function finish(env: Env, id: string, tx: SignInTransaction, claimed = false): Promise<Response> {
  const clear = `${COOKIE}${id}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`;
  // Two requests can reach the end together (a double click): the one that
  // removed the sign-in finishes it, so an app is connected once
  if (!claimed && !(await vaultOf(env).deleteSignIn(id))) {
    return page({
      title: "Already done",
      body: `<h1>Already done</h1><p>This sign-in finished in another tab or with an earlier click. Go back to your chat app, and connect again if it isn't connected.</p>`,
      status: 400,
      headers: { "Set-Cookie": clear },
    });
  }
  if (tx.kind === "authorize") {
    const request = tx.authRequest!;
    const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
      request,
      userId: "owner",
      metadata: {},
      scope: request.scope,
      props: { person: "owner" },
    });
    return page({
      title: "Connected",
      body: `<h1>Connected</h1><p>Going back to ${escapeHtml(tx.client?.host ?? "your chat app")}…</p><p><a href="${escapeHtml(redirectTo)}">Continue</a> if nothing happens.</p>`,
      refresh: redirectTo,
      headers: { "Set-Cookie": clear },
    });
  }
  return page({
    title: "Logged in",
    body: `<h1>Logged in to Wilma</h1><p>Go back to your chat and ask again. You can close this page.</p>`,
    headers: { "Set-Cookie": clear },
  });
}

function render(id: string, tx: SignInTransaction, error?: string): Response {
  const err = error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : "";
  const c = tx.kind === "authorize" ? tx.client : undefined;
  const who = c
    ? `<div class="who">${c.verified ? `<strong>${escapeHtml(c.name)}</strong>` : `An app calling itself <strong>${escapeHtml(c.name)}</strong> <span class="muted">(name not verified)</span>`} wants to read your Wilma through wilma-mcp-app. When you're done, you go back to <strong>${escapeHtml(c.host)}</strong>.</div>${
        c.known
          ? ""
          : `<p class="error" role="alert">${escapeHtml(c.host)} isn't a chat app this server knows. Continue only if you're connecting an app there yourself: whoever runs it can read your children's Wilma.</p>`
      }<p class="muted">Continue only if you started connecting from your own chat app just now. Someone else's chat app can send you this page too.</p>`
    : "";
  const hidden = `<input type="hidden" name="tx" value="${escapeHtml(id)}">`;
  const action = tx.kind === "authorize" ? "/authorize" : "/signin";
  const wilmaFields = (withSchool: boolean) => `${
    withSchool
      ? `<label for="school">School's Wilma</label>
<input id="school" name="school" list="wilmas" value="${escapeHtml(tx.school?.name ?? "")}" placeholder="Type a city or school, then pick" autocomplete="off" data-1p-ignore data-lpignore="true" required ${tx.school ? "" : "autofocus"}>
<datalist id="wilmas">${tenantOptions()}</datalist>
<p class="muted">Most city schools use their city's Wilma, e.g. Helsingin kaupunki for Helsinki.</p>`
      : ""
  }
<label for="username">Wilma username</label>
<input id="username" name="username" value="${escapeHtml(tx.username ?? "")}" autocomplete="username" required ${tx.school && !tx.username ? "autofocus" : ""}>
<label for="password">Wilma password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required ${tx.username ? "autofocus" : ""}>
<p class="muted">Kept encrypted on this server so it can log in again when Wilma ends the session. It goes only to your school's Wilma.</p>`;
  let title: string;
  let fields: string;
  if (tx.stage === "pin") {
    title = tx.kind === "authorize" ? "Connect to wilma-mcp-app" : "Log in to Wilma";
    fields = `${tx.kind === "signin" ? `<p class="muted">First your PIN, then your Wilma password.</p>` : ""}<label for="pin">PIN</label>
<input id="pin" name="pin" class="pin" type="password" ${tx.pinDigits ? `inputmode="numeric"` : ""} autocomplete="off" data-1p-ignore data-lpignore="true" required autofocus>
<p class="muted">The PIN you set for this wilma-mcp-app (OWNER_PIN in Cloudflare).</p>
${tx.kind === "authorize" ? `<label class="muted"><input type="checkbox" name="relogin" value="yes" style="width:auto"> Log in to Wilma again (another account or a new password)</label>` : ""}
<button type="submit">Continue</button>`;
  } else if (tx.stage === "wilma") {
    title = "Log in to Wilma";
    fields = `${wilmaFields(true)}<button type="submit">Log in</button>`;
  } else if (tx.stage === "school") {
    title = "Which Wilma?";
    const options = (tx.choices ?? [])
      .map(
        (s, i) =>
          `<label style="font-weight:400"><input type="radio" name="choice" value="${escapeHtml(s.url)}" style="width:auto" ${i === 0 ? "checked" : ""}> ${escapeHtml(s.name)} <span class="muted">${escapeHtml(s.url.replace(/^https:\/\//, ""))}</span></label>`,
      )
      .join("");
    fields = `<p>Several Wilmas match. Pick your school's:</p>${options}${wilmaFields(false)}<button type="submit">Log in</button>`;
  } else {
    title = "Two-step verification";
    fields = `<p class="muted">Your Wilma account asks for a code from your authenticator app.</p>
<label for="code">6-digit code</label>
<input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]*" autofocus>
<details><summary>Or save the setup key, so you're never asked again</summary>
<p class="muted" style="margin-top:8px">When Wilma ends the session, this server has to log in again. With the authenticator setup key (the letters and digits shown when you added Wilma to your authenticator app) it makes the code itself. Without it, your chat app gives you a link like this one each time. The key is kept encrypted, like your password.</p>
<label for="setup_key">Authenticator setup key</label>
<input id="setup_key" name="setup_key" type="password" autocomplete="off" data-1p-ignore autocapitalize="characters" spellcheck="false">
</details>
<button type="submit">Verify</button>`;
  }
  return page({
    title,
    body: `<h1>${title}</h1>${who}${err}<form method="post" action="${action}">${hidden}${fields}</form>`,
    status: error ? 400 : 200,
  });
}

export function pinError(check: Exclude<PinResult, { ok: true }>): string {
  const minutes = "retryAfterMs" in check ? Math.ceil(check.retryAfterMs / 60_000) : 0;
  switch (check.reason) {
    case "unset":
      return `This server's PIN (OWNER_PIN) isn't set, or is shorter than ${LIMITS.minPinLength} characters. Set it in the Cloudflare dashboard, then try again.`;
    case "locked":
      return `Too many wrong tries. Try again in ${minutes} minutes.`;
    case "locked-for-all":
      return `Too many wrong PINs from many networks, so this server refuses every PIN for ${Math.ceil(minutes / 60)} hours. Apps already connected keep working. Changing OWNER_PIN in the Cloudflare dashboard ends this now.`;
    default:
      return "That PIN isn't right.";
  }
}

/** Usernames compared as Wilma would most likely treat them: case and look-alike forms folded. */
function foldName(name: string): string {
  return name.normalize("NFKC").toLowerCase();
}

function errorPage(message: string, status: number): Response {
  return page({ title: "Can't continue", body: `<h1>Can't continue</h1><p>${escapeHtml(message)}</p>`, status });
}

/** The sign-in is gone. After a double click the browser shows this, not the first click's page: say how to go on. */
function endedPage(tx: SignInTransaction): Response {
  const next =
    tx.kind === "signin"
      ? "Go back to your chat and ask again."
      : "Go back to your chat app, and connect again if it isn't connected.";
  return errorPage(
    `This sign-in already ended: an earlier click or another tab finished it, or the login was deleted in Settings. ${next}`,
    409,
  );
}

function linkUsedPage(): Response {
  return errorPage("This sign-in link has expired or was already used. Ask again in your chat for a new one.", 410);
}

function tooManyPage(retryAfterMs: number): Response {
  return errorPage(
    `Too many sign-ins started from your network. Try again in ${Math.ceil(retryAfterMs / 60_000)} minutes.`,
    429,
  );
}

/**
 * Who's asking, for rate limits: the IP (an IPv6 address's /64, which is what
 * one connection gets), hashed.
 */
export async function clientKey(request: Request): Promise<string> {
  return (await sha256Hex(ipNetwork(request.headers.get("CF-Connecting-IP") ?? ""))).slice(0, 32);
}

function cookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

async function sha256Hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}
