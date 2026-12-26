/**
 * The sign-in steps of `/authorize` (authorize.ts: PIN, then Wilma, skipped
 * when a login is saved) and `/signin?t=…` (from a one-time link: the Wilma
 * step, after the PIN when a login is saved, so a leaked link can't be used to
 * guess the saved account's password. A link opened before that stops working
 * when a login is saved).
 * The Wilma login runs here in the fetch handler, never in the vault, because
 * only the fetch handler is placed in Finland.
 */
import {
  APIError,
  AuthenticationError,
  LoginBlockedError,
  type WilmaClient,
} from "@wilm-ai/wilma-client/core";
import { countCookies, readCookie, setCookie } from "./cookies.js";
import { Sealer, ipNetwork, randomId } from "./crypto.js";
import { encryptionKey, pinIsDigits, vaultOf, type Env } from "./env.js";
import { TICK, ask, escapeHtml, field, page, pick, pinField, takesLong } from "./html.js";
import { checkSignInLink } from "./signin-link.js";
import { findTenant, tenantNamed, tenantOptions } from "./tenants.js";
import { decodeSetupKey, totpCode } from "./totp.js";
import { loginUnclear, outsideFinland } from "./transport.js";
import { LIMITS, sameStep, type PinResult, type SignInStep, type SignInTransaction } from "./vault.js";
import { normalizeTenantUrl, resolveTenant, searchTenants } from "./vendor/wilmai/tenant-search.js";
import { tryLogin } from "./wilma.js";

const COOKIE = "wm-";

/** Sign-ins one IP may start per 15 minutes: plenty for a person, little for a script. */
const STARTS_PER_IP = 20;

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
  return startSignIn(env, {
    kind: "signin",
    stage: info ? "pin" : "school",
    ...(info && { pinDigits: pinIsDigits(env) }),
    linkNonce: link.nonce,
    ...(info && {
      school: { url: info.baseUrl, name: info.label ?? info.baseUrl },
      username: info.username,
      renews: true,
    }),
  });
}

/** From Settings, so after the PIN: log in again, to the saved account or another one. */
export async function signInAgain(env: Env): Promise<Response> {
  const info = await vaultOf(env).loginInfo();
  return startSignIn(env, {
    kind: "signin",
    ...(info
      ? { stage: "wilma", school: { url: info.baseUrl, name: info.label ?? info.baseUrl }, username: info.username }
      : { stage: "school" }),
  });
}

export async function limitStarts(request: Request, env: Env): Promise<Response | null> {
  const limit = await vaultOf(env).rateLimit(`start:${await clientKey(request)}`, STARTS_PER_IP, LIMITS.signInMs);
  return limit.ok ? null : tooManyPage(limit.retryAfterMs);
}

/** The cookie that binds a sign-in to this browser; set again on every step, as the sign-in's expiry moves. */
function bindCookie(env: Env, id: string, secret: string): string {
  return setCookie(env, `${COOKIE}${id}`, secret, LIMITS.signInMs / 1000);
}

export async function startSignIn(env: Env, start: Omit<SignInTransaction, "browser">): Promise<Response> {
  const id = randomId();
  const secret = randomId();
  const tx: SignInTransaction = { ...start, browser: await sha256Hex(secret) };
  await vaultOf(env).putSignIn(id, tx);
  const res = render(env, id, tx);
  res.headers.append("Set-Cookie", bindCookie(env, id, secret));
  return res;
}

export async function continueSignIn(request: Request, env: Env): Promise<Response> {
  const form = await request.formData().catch(() => null);
  if (!form) return errorPage("Something is missing", "Go back to your assistant and start again.", 400);
  const id = String(form.get("tx") ?? "");
  const tx = /^[\w-]{10,40}$/.test(id) ? await vaultOf(env).getSignIn(id) : null;
  const secret = readCookie(request, env, `${COOKIE}${id}`);
  const refused = !tx
    ? "no-sign-in"
    : !secret
      ? "no-cookie"
      : (await sha256Hex(secret)) !== tx.browser
        ? "other-cookie"
        : null;
  if (refused || !tx || !secret) {
    // Which check failed and how many sign-in cookies came, never their values: visible in `wrangler tail`
    console.log(`sign-in refused: ${refused}; sign-in cookies sent: ${countCookies(request, env, COOKIE)}`);
    // Not connecting an app: Settings can start it again, whether it came from there or from a link in the chat
    const settings = new URL(request.url).pathname === "/signin";
    return page({
      title: "This page is too old",
      status: 400,
      body: `<p>${settings ? "You can log in again in Settings." : "Go back to your assistant and start again."}</p>
<div class="end">${settings ? `<a class="go" href="/settings?show=login">Open Settings</a>` : ""}${ask("Why?", `A page like this works for 15 minutes, in the browser where it was opened. (${refused ?? "no-sign-in"})`)}</div>`,
    });
  }
  const res = await signInStep(request, env, form, id, tx);
  // The last step clears the cookie; every other one renews it
  if (!res.headers.has("Set-Cookie")) res.headers.append("Set-Cookie", bindCookie(env, id, secret));
  return res;
}

/** What went wrong with a step: with what was typed, with the setup `key`, or `elsewhere`, so that no field is marked wrong. */
type Problem = string | { key: string } | { elsewhere: string };

/**
 * Saves a step and shows it. If another request moved the sign-in on since this
 * one loaded it (at `loaded`), nothing is saved and the page shows where the
 * sign-in is now; `error` too, if it's about that same step.
 */
async function showStep(
  env: Env,
  id: string,
  tx: SignInTransaction,
  loaded: SignInStep,
  error?: Problem,
): Promise<Response> {
  const vault = vaultOf(env);
  if (await vault.updateSignIn(id, tx, loaded)) return render(env, id, tx, error);
  const current = await vault.getSignIn(id);
  return current ? render(env, id, current, sameStep(current, tx) ? error : undefined) : endedPage(tx);
}

async function signInStep(
  request: Request,
  env: Env,
  form: FormData,
  id: string,
  tx: SignInTransaction,
): Promise<Response> {
  const vault = vaultOf(env);
  // Another tab or an earlier click used the link, or someone logged in another
  // way since. That click may still be saving this sign-in's login, so the
  // sign-in is left to it.
  if (tx.linkNonce && !(await vault.peekLinkNonce(tx.linkNonce))) return linkUsedPage();
  const loaded: SignInStep = { stage: tx.stage, school: tx.school };
  // "Another school", or none of the ones found: back to the search
  if (form.has("other") && (tx.stage === "school" || tx.stage === "wilma") && !tx.renews) {
    tx.stage = "school";
    delete tx.school;
    delete tx.choices;
    delete tx.username;
    return showStep(env, id, tx, loaded);
  }
  // Another step's form, sent again (the back button, a second click): show the step it's at.
  // A password is only for the school it was typed for.
  const sent = form.has("pin") ? "pin" : form.has("password") ? "wilma" : form.has("code") ? "mfa" : form.has("school") || form.has("choice") ? "school" : null;
  if (sent !== tx.stage || (sent === "wilma" && form.get("at") !== tx.school?.url)) return render(env, id, tx);

  if (tx.stage === "pin") {
    const check = await vault.checkPin(String(form.get("pin") ?? ""), await clientKey(request));
    if (!check.ok) return showStep(env, id, tx, loaded, check.reason === "wrong" ? pinError(check) : { elsewhere: pinError(check) });
    // Already logged in to Wilma (e.g. connecting a second app): done. A
    // sign-in link is for logging in again, so it always goes on.
    const info = await vault.loginInfo();
    if (tx.kind === "authorize" && info) return finish(env, id, tx);
    tx.stage = tx.school ? "wilma" : "school";
    return showStep(env, id, tx, loaded);
  }

  if (tx.stage === "school") {
    const picked = String(form.get("choice") ?? "");
    let school = tx.choices?.find((c) => c.url === picked);
    if (!school) {
      const query = String(form.get("school") ?? "").trim();
      // A choice from an earlier search, sent again: show this one
      if (!query) return render(env, id, tx);
      const found = await resolveSchool(query);
      delete tx.choices;
      if ("error" in found) return showStep(env, id, tx, loaded, found.error);
      if ("choices" in found) {
        tx.choices = found.choices;
        return showStep(env, id, tx, loaded);
      }
      school = found.school;
    }
    delete tx.choices;
    tx.school = school;
    tx.stage = "wilma";
    return showStep(env, id, tx, loaded);
  }

  if (tx.stage === "wilma") {
    const username = tx.renews ? (tx.username ?? "") : String(form.get("username") ?? "").trim();
    const password = String(form.get("password") ?? "");
    tx.username = username;
    if (!username || !password) return render(env, id, tx, "Type both your username and password.");
    // A one-time link renews the saved login; another account needs the PIN, in Settings
    const saved = tx.linkNonce ? await vault.loginInfo() : null;
    if (saved && (saved.baseUrl !== tx.school!.url || foldName(saved.username) !== foldName(username))) {
      return render(env, id, tx, `This server already uses ${saved.username}'s Wilma. You can change that in Settings.`);
    }
    // Wilma gets the saved spelling, not a look-alike that folds to it
    if (saved) tx.username = saved.username;
    return attemptLogin(env, id, tx, loaded, password);
  }

  // stage "mfa": the code, or the setup key that makes codes
  const key = String(form.get("setup_key") ?? "").trim();
  const typed = String(form.get("code") ?? "").replace(/\s/g, "");
  if (key && !decodeSetupKey(key)) {
    return render(env, id, tx, { key: "That isn't a setup key. It's many letters and digits, not the 6 digits." });
  }
  if (!key && !/^\d{6}$/.test(typed)) return render(env, id, tx, "Type the 6 digits from your authenticator app.");
  return attemptLogin(env, id, tx, loaded, tx.password ?? "", key || undefined, typed);
}

/** One Wilma login from the page, reserved against the limits before it's made. */
async function attemptLogin(
  env: Env,
  id: string,
  tx: SignInTransaction,
  loaded: SignInStep,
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
        { elsewhere: `Too many tries. Try again in ${Math.ceil(turn.retryAfterMs / 60_000)} minutes.` },
      );
    }
    // Refused, not ended: a login made before this one may still finish the
    // sign-in. A link's count outlasts the link, so there's no sixth try.
    return startAgain(tx, "Too many tries", { chat: "Go back to your chat and ask again: you get a new link.", app: "Go back to your assistant and connect again." }, 429);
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
    tx.linkNonce,
  );
  if (!saved) return tx.linkNonce ? linkUsedPage() : endedPage(tx);
  return finish(env, id, tx, true);
}

function loginError(err: unknown, inMfa: boolean, withKey: boolean): Problem {
  const away = outsideFinland(err);
  if (away) return { elsewhere: `This school's Wilma doesn't answer your server right now. Try again in a few minutes. (${away.colo})` };
  const unclear = loginUnclear(err);
  if (unclear?.status) return { elsewhere: `Wilma gave an unexpected answer. Try again in a few minutes. (HTTP ${unclear.status})` };
  if (err instanceof LoginBlockedError) {
    return { elsewhere: "This school's Wilma doesn't let your server in. Your password wasn't sent." };
  }
  if (err instanceof AuthenticationError) {
    if (inMfa) {
      return withKey
        ? { key: "That setup key didn't work. Check it, or type the 6 digits instead." }
        : "That code didn't work. Wait for the next one and try again.";
    }
    return "Wilma didn't accept that. Check your username and password.";
  }
  if (err instanceof APIError) return { elsewhere: `Wilma gave an unexpected answer. Try again in a few minutes. (${err.message})` };
  return { elsewhere: `Wilma can't be reached. Try again in a few minutes. (${err instanceof Error ? err.message : String(err)})` };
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
      return { error: "That isn't a Wilma address. Type your city or school." };
    }
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.inschool\.fi$/.test(host)) {
      return { error: "That isn't a Wilma address: they end in .inschool.fi. Or type your city or school." };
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
      return { error: `No Wilma found for “${query.slice(0, 40)}”. Try the city the school is in.` };
    }
    return { choices: found.map((t) => ({ url: t.url, name: t.name })) };
  }
}

/** `claimed`: saveLoginFor already finished (deleted) the sign-in for this request. */
async function finish(env: Env, id: string, tx: SignInTransaction, claimed = false): Promise<Response> {
  const clear = setCookie(env, `${COOKIE}${id}`, "", 0);
  // Two requests can reach the end together (a double click): the one that
  // removed the sign-in finishes it, so an app is connected once
  if (!claimed && !(await vaultOf(env).deleteSignIn(id))) {
    const res = endedPage(tx, 400);
    res.headers.append("Set-Cookie", clear);
    return res;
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
    const back = escapeHtml(backTo(tx));
    return page({
      above: TICK,
      title: "Done",
      body: `<p>Going back to ${back}…</p><div class="end"><a class="go" href="${escapeHtml(redirectTo)}">Go to ${back}</a></div>`,
      refresh: redirectTo,
      headers: { "Set-Cookie": clear },
    });
  }
  return page({
    above: TICK,
    title: "Done, you're logged in",
    body: tx.linkNonce
      ? `<p>Go back to your chat and ask again. For example:</p><p class="say">What do the kids have at school tomorrow?</p>`
      : `<div class="end"><a class="go" href="/settings">Back to Settings</a></div>`,
    headers: { "Set-Cookie": clear },
  });
}

/** Where the person came from, by a name they know. */
function backTo(tx: SignInTransaction): string {
  return tx.client?.assistant ?? (tx.client?.ownComputer ? "your app" : tx.client?.host) ?? "your assistant";
}

/** On each button that logs in to Wilma */
const LOGS_IN = takesLong("Logging in…", "Still logging in. It's taking longer than usual.");

const safe = (env: Env) =>
  `${env.LOCAL ? "It stays on this computer" : "It's kept locked on your own server"}, and goes only to your school's Wilma. It's needed to log in for you.`;

function render(env: Env, id: string, tx: SignInTransaction, problem?: Problem): Response {
  const action = tx.kind === "authorize" ? "/authorize" : "/signin";
  /** Its own form: a password manager may press a button by itself, which must be the main one */
  const form = (fields: string) => `<form method="post" action="${action}"><input type="hidden" name="tx" value="${escapeHtml(id)}">${fields}</form>`;
  const wrongKey = typeof problem === "object" && "key" in problem;
  const error = typeof problem !== "object" ? problem : "key" in problem ? problem.key : problem.elsewhere;
  const show = (title: string, body: string) => page({ title, body, error, status: error ? 400 : 200 });
  const wrong = typeof problem === "string";

  if (tx.stage === "pin") {
    const fields = `<div class="fields">${pinField({ digits: tx.pinDigits, wrong })}</div>`;
    const forgot = error ? forgotPin(env) : "";
    const c = tx.client;
    if (!c) return show("Enter your PIN", `<p>Then you can log in to Wilma again.</p>${form(`${fields}<div class="end"><button class="go">Next</button>${forgot}</div>`)}`);
    const sure = c.assistant !== undefined || c.ownComputer;
    const itself = c.assistant ? "" : `It calls itself “${escapeHtml(c.name.slice(0, 60))}”. `;
    return show(
      `Let ${c.assistant ?? (c.ownComputer ? "an app on this computer" : c.host)} read your Wilma?`,
      `<p>It can also send messages, report absences and apply for leave.</p>
${sure ? `<p>${itself}Only if you just asked for this${c.assistant ? ` in ${c.assistant}` : ""}.</p>` : `<p class="warn">We don't know this app. ${itself}Go on only if you're setting it up yourself.</p>`}
${form(`${fields}<div class="end"><button class="go">Allow</button>${forgot || `<a class="quiet" href="/no">No</a>`}</div>`)}`,
    );
  }

  if (tx.stage === "school") {
    if (tx.choices) {
      return show(
        "Which one is it?",
        `${form(`<div class="fields">${tx.choices.map((s) => pick(s.name, s.url.replace(/^https:\/\//, ""), { name: "choice", value: s.url })).join("")}</div>`)}
<div class="end">${form(`<button class="quiet" name="other" value="yes">None of these</button>`)}</div>`,
      );
    }
    const school = field({ name: "school", label: "City or school", autocomplete: "off", wrong, attributes: `list="wilmas"` });
    return show(
      "Where is the school?",
      form(`<div class="fields">${school}</div><datalist id="wilmas">${tenantOptions()}</datalist><div class="end"><button class="go">Next</button></div>`),
    );
  }

  if (tx.stage === "wilma") {
    const at = `<input type="hidden" name="at" value="${escapeHtml(tx.school!.url)}">`;
    const password = field({ name: "password", label: "Wilma password", type: "password", autocomplete: "current-password", wrong });
    if (tx.renews) {
      return show(
        "Log in to Wilma again",
        `<p>${escapeHtml(tx.school!.name)}</p>
${form(`${at}<div class="fields">${field({ name: "username", label: "Username", autocomplete: "username", value: tx.username, attributes: "readonly" })}${password}</div>
<div class="end"><button class="go"${LOGS_IN}>Log in</button>${ask("Is my password safe?", safe(env))}</div>`)}`,
      );
    }
    const username = field({ name: "username", label: "Username", autocomplete: "username", value: tx.username, attributes: `autocapitalize="none" spellcheck="false"` });
    return show(
      "Log in to Wilma",
      `<p>${escapeHtml(tx.school!.name)}</p>
${form(`${at}<div class="fields">${username}${password}</div><div class="end"><button class="go"${LOGS_IN}>Log in</button>${ask("Is my password safe?", safe(env))}</div>`)}
${form(`<button class="quiet" name="other" value="yes">Another school</button>`)}`,
    );
  }

  return show(
    "Enter the code from your phone",
    `<p>Your authenticator app shows it.</p>
${form(`<div class="fields">${field({ name: "code", label: "6 digits", autocomplete: "one-time-code", wrong, optional: true, attributes: `inputmode="numeric"` })}</div>
<div class="end"><button class="go"${LOGS_IN}>Next</button>${ask(
      "Don't want to be asked again?",
      "Type the setup key instead: the letters and digits you got when you added Wilma to your authenticator app. Your server then makes the codes itself, and keeps the key locked like your password.",
      // Not a password field: password managers would fill in the Wilma password, or save the key in its place
      field({ name: "setup_key", label: "Setup key", autocomplete: "off", wrong: wrongKey, optional: true, attributes: `autocapitalize="characters" autocorrect="off" spellcheck="false"` }),
      wrongKey,
    )}</div>`)}`,
  );
}

/** Shown after a wrong PIN. */
export function forgotPin(env: Env): string {
  return ask(
    "Forgot your PIN?",
    env.LOCAL
      ? `Run <b>${escapeHtml(env.LOCAL.reset)}</b> in a terminal. Then log in to Wilma again and choose a new PIN.`
      : `In <a href="https://dash.cloudflare.com" target="_blank" rel="noopener">Cloudflare</a>, open this Worker, then <b>Settings</b> and <b>Variables and Secrets</b>. Change <b>OWNER_PIN</b>. Your assistants stay connected.`,
  );
}

export function pinError(check: Exclude<PinResult, { ok: true }>): string {
  const minutes = "retryAfterMs" in check ? Math.ceil(check.retryAfterMs / 60_000) : 0;
  switch (check.reason) {
    case "unset":
      return "This server has no PIN yet, or a too short one. Its start page says how to set it.";
    case "locked":
      return `Too many wrong tries. Try again in ${minutes} minutes.`;
    case "locked-for-all":
      return `Too many wrong tries. This server takes no PIN for ${Math.ceil(minutes / 60)} hours, or until you change it. Your assistants keep working.`;
    default:
      return "That PIN isn't right. Try again.";
  }
}

/** Usernames compared as Wilma would most likely treat them: case and look-alike forms folded. */
function foldName(name: string): string {
  return name.normalize("NFKC").toLowerCase();
}

export function errorPage(title: string, whatToDo: string, status: number): Response {
  return page({ title, body: `<p>${escapeHtml(whatToDo)}</p>`, status });
}

/** The sign-in is gone. After a double click the browser shows this, not the first click's page: say how to go on. */
function endedPage(tx: SignInTransaction, status = 409): Response {
  return startAgain(
    tx,
    "This is already finished",
    { chat: "Go back to your chat and ask again.", app: "Go back to your assistant, and connect again if it isn't connected." },
    status,
  );
}

/** The end of a sign-in, and where to go from there: where it was started. A link from the chat can't change the account, so Settings leads back to Settings. */
function startAgain(tx: SignInTransaction, title: string, say: { chat: string; app: string }, status: number): Response {
  if (tx.kind === "signin" && !tx.linkNonce) {
    return page({ title, status, body: `<p>You can see your Wilma login in Settings, and log in again there.</p><div class="end"><a class="go" href="/settings?show=login">Open Settings</a></div>` });
  }
  return errorPage(title, tx.kind === "signin" ? say.chat : say.app, status);
}

function linkUsedPage(): Response {
  return errorPage("This link doesn't work any more", "Links work once, for 15 minutes. Ask in your chat for a new one.", 410);
}

function tooManyPage(retryAfterMs: number): Response {
  return errorPage("Too many tries", `Try again in ${Math.ceil(retryAfterMs / 60_000)} minutes.`, 429);
}

/**
 * Who's asking, for rate limits: the IP (an IPv6 address's /64, which is what
 * one connection gets), hashed.
 */
export async function clientKey(request: Request): Promise<string> {
  return (await sha256Hex(ipNetwork(request.headers.get("CF-Connecting-IP") ?? ""))).slice(0, 32);
}

async function sha256Hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}
