/**
 * The sign-in pages. `/authorize` connects an MCP client (ChatGPT, Muse,
 * Claude): the owner enters this server's passphrase, then logs in to Wilma
 * (skipped when a login is saved, e.g. connecting a second app).
 * `/signin?t=…` (a one-time link a tool hands out) is the Wilma step alone,
 * for when the saved login needs a person: a changed password, or a two-step
 * code with no authenticator key saved.
 *
 * Wilma requests leave from here, in the Worker's fetch handler, so they come
 * from Finland like the tools' (see transport.ts). Each sign-in lives in the
 * vault for 10 minutes, bound to the browser that started it by a cookie.
 * Nothing else is written before the passphrase (or the link) checks out, and
 * starting sign-ins is rate-limited per IP.
 */
import {
  APIError,
  AuthenticationError,
  LoginBlockedError,
  type WilmaClient,
} from "@wilm-ai/wilma-client/core";
import { AuthorizationError, type AuthRequest } from "@cloudflare/workers-oauth-provider";
import { Sealer, ipNetwork, randomId } from "./crypto.js";
import { encryptionKey, vaultOf, type Env } from "./env.js";
import { escapeHtml, page } from "./html.js";
import { checkSignInLink } from "./signin-link.js";
import { findTenant } from "./tenants.js";
import { decodeSetupKey, totpCode } from "./totp.js";
import { outsideFinland } from "./transport.js";
import { LIMITS, type SignInTransaction } from "./vault.js";
import { normalizeTenantUrl, resolveTenant, searchTenants } from "./vendor/wilmai/tenant-search.js";
import { tryLogin } from "./wilma.js";

const COOKIE = "__Host-wm-";

/** Sign-ins one IP may start per 10 minutes: plenty for a person, little for a script. */
const STARTS_PER_IP = 20;

/** Where chat apps send people back to; anything else gets a warning. */
// Muse's is added once a real connection shows which host it redirects to.
const KNOWN_HOSTS = new Set(["claude.ai", "claude.com", "chatgpt.com", "chat.openai.com"]);

export async function handleAuthorize(request: Request, env: Env): Promise<Response> {
  if (request.method === "POST") return continueSignIn(request, env);
  let authRequest: AuthRequest;
  try {
    authRequest = await env.OAUTH_PROVIDER.parseAuthRequest(request);
  } catch (err) {
    if (err instanceof AuthorizationError && err.redirectTo) {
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
      known: !consent.redirectIsLoopback && KNOWN_HOSTS.has(consent.redirectHost),
    },
    stage: "passphrase",
  });
}

export async function handleSignInLink(request: Request, env: Env): Promise<Response> {
  if (request.method === "POST") return continueSignIn(request, env);
  const token = new URL(request.url).searchParams.get("t") ?? "";
  const sealer = new Sealer(() => encryptionKey(env));
  // Opening the link doesn't use it up (previews, reloads): signing in does
  const link = await checkSignInLink(vaultOf(env), sealer, token);
  if (!link) return linkUsedPage();
  // A link renews the saved login: same Wilma, same username
  const info = await vaultOf(env).loginInfo();
  return startSignIn(request, env, {
    kind: "signin",
    stage: "wilma",
    linkNonce: link.nonce,
    ...(info && {
      school: { url: info.baseUrl, name: info.label ?? info.baseUrl },
      username: info.username,
    }),
  });
}

async function startSignIn(
  request: Request,
  env: Env,
  start: Omit<SignInTransaction, "browser" | "attempts">,
): Promise<Response> {
  const vault = vaultOf(env);
  const limit = await vault.rateLimit(`start:${await clientKey(request)}`, STARTS_PER_IP, LIMITS.signInMs);
  if (!limit.ok) return tooManyPage(limit.retryAfterMs);
  const id = randomId();
  const secret = randomId();
  const tx: SignInTransaction = { ...start, browser: await sha256Hex(secret), attempts: 0 };
  await vault.putSignIn(id, tx);
  const res = render(id, tx);
  res.headers.append(
    "Set-Cookie",
    `${COOKIE}${id}=${secret}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${LIMITS.signInMs / 1000}`,
  );
  return res;
}

async function continueSignIn(request: Request, env: Env): Promise<Response> {
  const form = await request.formData();
  const id = String(form.get("tx") ?? "");
  const vault = vaultOf(env);
  const tx = /^[\w-]{10,40}$/.test(id) ? await vault.getSignIn(id) : null;
  const secret = cookie(request, `${COOKIE}${id}`);
  if (!tx || !secret || (await sha256Hex(secret)) !== tx.browser) {
    return errorPage("This sign-in expired or was started in another browser. Start again.", 400);
  }

  if (tx.stage === "passphrase") {
    const check = await vault.checkPassphrase(String(form.get("passphrase") ?? ""), await clientKey(request));
    if (!check.ok) {
      const error = check.retryAfterMs
        ? `Too many wrong tries. Try again in ${Math.ceil(check.retryAfterMs / 60_000)} minutes.`
        : "That password isn't right.";
      return render(id, tx, error);
    }
    // Already logged in to Wilma (e.g. connecting a second app): done, unless
    // the owner asked to log in again (another account, a new password)
    const info = await vault.loginInfo();
    if (info && form.get("relogin") !== "yes") return finish(env, id, tx);
    tx.stage = "wilma";
    if (info) {
      tx.school = { url: info.baseUrl, name: info.label ?? info.baseUrl };
      tx.username = info.username;
    }
    await vault.putSignIn(id, tx);
    return render(id, tx);
  }

  // Another tab finished with this link meanwhile
  if (tx.linkNonce && !(await vault.peekLinkNonce(tx.linkNonce))) {
    await vault.deleteSignIn(id);
    return linkUsedPage();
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
        await vault.putSignIn(id, tx);
        return render(id, tx, resolved.error);
      }
      if ("choices" in resolved) {
        tx.stage = "school";
        tx.choices = resolved.choices;
        delete tx.school;
        await vault.putSignIn(id, tx);
        return render(id, tx);
      }
      tx.school = resolved.school;
    }
    if (!tx.school) return render(id, tx, "Pick your school's Wilma.");
    if (!username || !password) return render(id, tx, "Enter your Wilma username and password.");
    // A one-time link renews the saved login; another account needs the passphrase
    const saved = tx.kind === "signin" ? await vault.loginInfo() : null;
    if (saved && (saved.baseUrl !== tx.school.url || saved.username.toLowerCase() !== username.toLowerCase())) {
      return render(
        id,
        tx,
        `This server is connected to ${saved.label ?? saved.baseUrl} as ${saved.username}. To use another Wilma account, connect again from your chat app and tick "Log in to Wilma again" after the password.`,
      );
    }
    delete tx.choices;
    tx.stage = "wilma";
    return attemptLogin(env, id, tx, password);
  }

  // stage "mfa": the code, or the setup key that makes codes
  const key = String(form.get("setup_key") ?? "").trim();
  const typed = String(form.get("code") ?? "").replace(/\s/g, "");
  if (key && !decodeSetupKey(key)) {
    return render(id, tx, "That setup key isn't valid. It's the letters and digits shown when you set up the authenticator app (not the 6-digit code).");
  }
  if (!key && !/^\d{6}$/.test(typed)) return render(id, tx, "Enter the 6-digit code from your authenticator app.");
  return attemptLogin(env, id, tx, tx.password ?? "", key || undefined, typed);
}

/** One Wilma login from the page; each counts toward the sign-in's attempts. */
async function attemptLogin(
  env: Env,
  id: string,
  tx: SignInTransaction,
  password: string,
  setupKey?: string,
  code?: string,
): Promise<Response> {
  const vault = vaultOf(env);
  if (tx.attempts >= LIMITS.maxAttempts) {
    await vault.deleteSignIn(id);
    return errorPage("Too many attempts. Start again.", 429);
  }
  tx.attempts++;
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
      // Kept (sealed, 10 minutes) to log in again with the code
      tx.password = password;
      await vault.putSignIn(id, tx);
      return render(id, tx);
    }
    client = result.client;
  } catch (err) {
    await vault.putSignIn(id, tx);
    return render(id, tx, loginError(err, inMfa, !!setupKey));
  }

  await vault.saveLogin(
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
  if (tx.linkNonce) await vault.consumeLinkNonce(tx.linkNonce);
  return finish(env, id, tx);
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

/** A Wilma address, or a city or school name to look up. */
async function resolveSchool(query: string): Promise<Resolved> {
  if (/^https?:\/\//i.test(query) || /\.inschool\.fi\/?$/i.test(query)) {
    const url = normalizeTenantUrl(/^https?:\/\//i.test(query) ? query : `https://${query}`);
    if (!/^https:\/\/[a-z0-9.-]+(\/[\w./-]*)?$/i.test(url)) return { error: "That isn't a Wilma address." };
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

async function finish(env: Env, id: string, tx: SignInTransaction): Promise<Response> {
  await vaultOf(env).deleteSignIn(id);
  const clear = `${COOKIE}${id}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`;
  if (tx.kind === "authorize") {
    const request = tx.authRequest!;
    // One person, one Wilma login; each app gets its own grant
    const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
      request,
      userId: "owner",
      metadata: {},
      scope: request.scope,
      props: { person: "owner" },
    });
    return new Response(null, { status: 302, headers: { Location: redirectTo, "Set-Cookie": clear } });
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
    ? `<div class="who"><strong>${escapeHtml(c.name)}</strong>${c.verified ? "" : ` <span class="muted">(name not verified)</span>`} wants to read your Wilma through wilma-mcp-app. When you're done, you go back to <strong>${escapeHtml(c.host)}</strong>.</div>${
        c.known
          ? ""
          : `<p class="error" role="alert">${escapeHtml(c.host)} isn't a chat app this server knows. Continue only if you're connecting an app there yourself: whoever runs it can read your children's Wilma.</p>`
      }`
    : "";
  const hidden = `<input type="hidden" name="tx" value="${escapeHtml(id)}">`;
  const action = tx.kind === "authorize" ? "/authorize" : "/signin";
  const wilmaFields = (withSchool: boolean) => `${
    withSchool
      ? `<label for="school">School's Wilma</label>
<input id="school" name="school" value="${escapeHtml(tx.school?.name ?? "")}" placeholder="City, school or https://….inschool.fi" required ${tx.school ? "" : "autofocus"}>
<p class="muted">Most city schools use their city's Wilma: type the city.</p>`
      : ""
  }
<label for="username">Wilma username</label>
<input id="username" name="username" value="${escapeHtml(tx.username ?? "")}" autocomplete="username" required ${tx.school && !tx.username ? "autofocus" : ""}>
<label for="password">Wilma password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required ${tx.username ? "autofocus" : ""}>
<p class="muted">Kept encrypted on this server so it can log in again when Wilma ends the session. It goes only to your school's Wilma.</p>`;
  let title: string;
  let fields: string;
  if (tx.stage === "passphrase") {
    title = "Connect to wilma-mcp-app";
    fields = `<label for="passphrase">wilma-mcp-app password</label>
<input id="passphrase" name="passphrase" type="password" autocomplete="current-password" required autofocus>
<p class="muted">The password chosen when this wilma-mcp-app was set up (OWNER_PASSPHRASE).</p>
<label class="muted"><input type="checkbox" name="relogin" value="yes" style="width:auto"> Log in to Wilma again (another account or a new password)</label>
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
<input id="setup_key" name="setup_key" autocomplete="off" autocapitalize="characters" spellcheck="false">
</details>
<button type="submit">Verify</button>`;
  }
  return page({
    title,
    body: `<h1>${title}</h1>${who}${err}<form method="post" action="${action}">${hidden}${fields}</form>`,
    status: error ? 400 : 200,
    // The last step redirects to the client: its origin must be an allowed form target
    formAction: tx.kind === "authorize" ? redirectOrigin(tx) : undefined,
  });
}

function errorPage(message: string, status: number): Response {
  return page({ title: "Can't continue", body: `<h1>Can't continue</h1><p>${escapeHtml(message)}</p>`, status });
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

function redirectOrigin(tx: SignInTransaction): string[] {
  try {
    return [new URL(tx.authRequest!.redirectUri).origin];
  } catch {
    return [];
  }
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
