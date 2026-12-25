/**
 * Wilma access for tools and the sign-in page. The vault is the session store:
 * Wilma keeps one session per account, so every connected app must continue
 * the same one rather than log in and end the others'. Two-step codes come
 * from the saved authenticator key; without one, a person has to give the
 * code on a sign-in page.
 */
import {
  AuthenticationError,
  CredentialsUnavailableError,
  DOWNLOAD_TIMEOUT_MS,
  LoginBlockedError,
  MfaRequiredError,
  NetworkError,
  WilmaClient,
  isHtmlResponse,
  setDefaultTransport,
  setExternalFetcher,
  type WilmaProfile,
} from "@wilm-ai/wilma-client/core";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { callSignal } from "./call.js";
import { Sealer } from "./crypto.js";
import { allowedColos, encryptionKey, vaultOf, type Env, type VaultStub } from "./env.js";
import { createSignInLink } from "./signin-link.js";
import { CODE_MS, totpCode } from "./totp.js";
import { loginUnclear, outsideFinland, workersTransport, type LoginUnclearError } from "./transport.js";
import { LIMITS, type WilmaLogin } from "./vault.js";
import {
  WilmaAccess,
  dropPooledSession,
  logoutSession,
  useSessionStore,
  type AccessAccount,
} from "./vendor/wilmai/agent-data.js";
import { textResult } from "./vendor/wilmai/mcp-tools.js";
import { MaybeSentError, loginRefused } from "./writes.js";
import { keychainLoginKeys, type SessionKeys } from "./vendor/wilmai/session-keys.js";

/** Thrown from the MFA callback when no authenticator key is saved; becomes a sign-in link. */
export class CodeNeededError extends Error {
  constructor() {
    super("Wilma asks for a two-step verification code");
    this.name = "CodeNeededError";
  }
}

/** fetch() that ends when the site stops sending for a minute, as fetchPublic does: a big file on a slow line still comes. */
async function fetchWhileItAnswers(url: URL): Promise<Response> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stop.abort(new Error(`${url.host} didn't answer in time`)), DOWNLOAD_TIMEOUT_MS);
  };
  wait();
  try {
    const response = await fetch(url, { redirect: "follow", headers: { Accept: "*/*" }, signal: stop.signal });
    if (!response.ok || !response.body || isHtmlResponse(response)) {
      clearTimeout(timer);
      return response;
    }
    const watched = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, out) {
        wait();
        out.enqueue(chunk);
      },
      flush: () => clearTimeout(timer),
    });
    const headers = new Headers(response.headers);
    headers.delete("Content-Encoding"); // fetch() has unpacked it
    return new Response(response.body.pipeThrough(watched), { status: response.status, headers });
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
}

/**
 * Files that bulletins link to on other sites, fetched like a signed-out
 * browser: no Wilma cookies, redirects followed. `global_fetch_strictly_public`
 * keeps fetch() off private and internal addresses on Cloudflare; on the
 * owner's own computer fetchPublic does. A web page instead of a file is "not
 * a file" (null).
 */
export async function fetchExternalFile(env: Env, url: string): Promise<Response | null> {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const response = await (env.LOCAL ? env.LOCAL.fetchPublic(parsed) : fetchWhileItAnswers(parsed));
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`The linked site answered HTTP ${response.status}`);
  }
  if (isHtmlResponse(response)) {
    await response.body?.cancel();
    return null;
  }
  return response;
}

/**
 * Point the client and the tool layer at this Worker's transport and vault.
 * Called for each request, but the settings are the isolate's, and a pooled
 * client keeps the ones it was made with: they serve other requests too. So
 * they may hold `env`, but never a vault stub, which Cloudflare lets only the
 * request that made it use; the session would silently not be read or saved.
 */
export function useWorker(env: Env): VaultStub {
  setDefaultTransport(workersTransport(allowedColos(env)));
  setExternalFetcher((url) => fetchExternalFile(env, url));
  useSessionStore({
    load: (account) => vaultOf(env).loadSession(account),
    save: (account, state) => vaultOf(env).saveSession(account, state),
    remove: (account) => vaultOf(env).removeSession(account),
  });
  return vaultOf(env);
}

/** The session is the account's, for the vault to check; the pool key changes with each saved login. */
function keysFor(login: WilmaLogin, version: number): SessionKeys {
  return keychainLoginKeys(login.baseUrl, login.username, String(version));
}

function profileOf(login: WilmaLogin): WilmaProfile {
  return { baseUrl: login.baseUrl, username: login.username, password: login.password };
}

/**
 * Answers Wilma's two-step challenge with a code from the saved setup key.
 * Wilma takes a code once, so a login soon after another, or whose code Wilma
 * refused because the owner had just used it in the browser, waits for the
 * next: at most 30 seconds, half of what an MCP client gives a call unless
 * told otherwise. The library starts another login when one fails. If the code
 * that was waited for is refused too, that login sends it again rather than
 * wait once more, so that a wrong key is found out within the same call. When
 * Wilma was so slow that the next code has begun and been sent as well, it stops.
 */
function mfaFor(env: Env, login: WilmaLogin, version: number): () => Promise<string> {
  const key = login.totpSecret;
  if (!key) {
    return async () => {
      throw new CodeNeededError();
    };
  }
  let awaited: { step: number; call?: AbortSignal } | undefined;
  return async () => {
    let code = await vaultOf(env).claimCode(version);
    const waitedFor = awaited?.call === callSignal() ? awaited?.step : undefined;
    if (!code.ok && code.step !== waitedFor) {
      if (waitedFor !== undefined) throw loginStopped();
      await nextCode(code.retryAfterMs);
      code = await vaultOf(env).claimCode(version);
      if (!code.ok) throw loginStopped();
      awaited = { step: code.step, call: callSignal() };
    }
    return totpCode(key, code.step * CODE_MS);
  };
}

/** A NetworkError, because the library tries to log in again after any other. */
const loginStopped = () => new NetworkError(TOOL_LOGIN_REFUSED["login-busy"]);

/**
 * Ends with the tool call that waits. The calls that share its login then hear
 * so and can log in themselves; without this, a call given up on Cloudflare
 * would leave them a login that never ends.
 */
function nextCode(ms: number): Promise<void> {
  const signal = callSignal();
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(loginStopped());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms + 50);
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
  });
}

/**
 * A sign-in page on this Worker, as a tool answer: the person opens it, signs
 * in to Wilma there, and asks again. Their password never goes through the chat.
 */
export async function signInAnswer(
  env: Env,
  origin: string,
  reason: string,
  isError = true,
): Promise<CallToolResult> {
  const link = await createSignInLink(vaultOf(env), new Sealer(() => encryptionKey(env)), origin);
  if (!link) {
    return textResult(
      `${reason}\nToo many sign-in links were made in the last hour; try again later. Don't retry now.`,
      true,
    );
  }
  return textResult(
    [
      reason,
      `Ask the user to open this sign-in page (valid ${LIMITS.signInMs / 60_000} minutes) and log in to Wilma there:`,
      link,
      "Then try again. Never ask the user to type their Wilma password or a verification code into the chat.",
    ].join("\n"),
    isError,
  );
}

/** Runs a tool with Wilma access and turns failures into answers the assistant can act on. */
export async function withAccess(
  env: Env,
  origin: string,
  run: (access: WilmaAccess) => Promise<CallToolResult>,
): Promise<CallToolResult> {
  const vault = useWorker(env);
  const { login, version } = await vault.loginWithVersion();
  if (!login) {
    return signInAnswer(
      env,
      origin,
      (await vault.loginUnreadable())
        ? "The saved Wilma login can't be opened: this server's TOKEN_ENCRYPTION_KEY changed. Put the old key back, or log in again."
        : "Nobody has logged in to Wilma on this server yet.",
    );
  }
  if (await vault.loginRejected(version)) {
    return signInAnswer(env, origin, "Wilma rejected the saved login (the password may have changed), so this server stopped using it.");
  }
  const account = toolAccount(env, login, version);
  try {
    return await run(new WilmaAccess(account));
  } catch (err) {
    if (cutShort(err)) {
      dropPooledSession(account.keys!);
      return textResult(TOOL_LOGIN_REFUSED["login-busy"], true);
    }
    // Logging in again with a refused password could get the account locked
    const cause = err instanceof MaybeSentError ? err.cause : err;
    if (loginRefused(cause)) await vault.markLoginRejected(version);
    const unclear = loginUnclear(err);
    if (unclear) {
      // This client has the password now; a new one asks for it, and is told of the pause. So before anything is waited for
      dropPooledSession(account.keys!);
      await vault.pauseToolLogins(version, pauseAfter(unclear));
    }
    if (err instanceof MaybeSentError && err.answer) {
      if (unclear) return err.answer;
      const [{ text }] = err.answer.content as { type: "text"; text: string }[];
      // Not the sign-in answer: its "then try again" would invite a second send.
      return textResult(`${text} Wilma also refused the saved login, so this server stopped using it; the next call gives a sign-in link.`, true);
    }
    return errorAnswer(env, origin, err);
  }
}

/**
 * The call shared the login of another one, whose request Cloudflare ended
 * before Wilma had answered: a call that the assistant gave up goes on for 30
 * seconds at most. That login never ends, so the next call needs a new client.
 */
const cutShort = (err: unknown): boolean => err instanceof Error && /created by a request that has since ended/i.test(err.message);

/**
 * The saved login as the tool layer uses it. A saved session is continued;
 * the password is given only for a new login, and only on this call's turn
 * (Vault.claimToolLogin): calls in flight together would each try a password
 * Wilma has started refusing, and enough refusals can lock the account. After
 * its first login a client keeps the password and asks for no turn: when the
 * password has changed, each isolate with such a client can try the old one
 * once more before the refusal is saved.
 */
export function toolAccount(env: Env, login: WilmaLogin, version: number): AccessAccount {
  return {
    profile: { ...profileOf(login), password: "" },
    password: async () => {
      const turn = await vaultOf(env).claimToolLogin(version);
      if (!turn.ok) {
        const why = turn.reason === "login-paused" ? pausedFor(turn.retryAfterMs) : TOOL_LOGIN_REFUSED[turn.reason];
        throw new CredentialsUnavailableError(why, { reason: turn.reason });
      }
      return login.password;
    },
    keys: keysFor(login, version),
    mfa: mfaFor(env, login, version),
    label: login.label ?? null,
  };
}

const TOOL_LOGIN_REFUSED = {
  "login-busy": "Another request is logging in to Wilma right now. Try again in a few seconds.",
  "login-rejected": "Wilma rejected the saved login (the password may have changed), so this server stopped using it.",
} as const;

/** After an outage, as long as a login's turn: the client that tried may have taken none. */
const pauseAfter = (unclear: LoginUnclearError): number => (unclear.outage ? LIMITS.toolLoginMs : LIMITS.loginPauseMs);

const pausedFor = (ms: number): string =>
  `Wilma didn't say yes or no to this server's last login. That's likely a problem at Wilma or in the connection: the login is still saved, and this server can try it again in ${ms > 60_000 ? `${Math.ceil(ms / 60_000)} minutes` : `${Math.ceil(ms / 1000)} seconds`}. Don't retry before.`;

export async function errorAnswer(env: Env, origin: string, err: unknown): Promise<CallToolResult> {
  const away = outsideFinland(err);
  if (away) return textResult(away.message, true);
  if (err instanceof CredentialsUnavailableError && (err.reason === "login-busy" || err.reason === "login-paused")) return textResult(err.message, true);
  const unclear = loginUnclear(err);
  if (unclear) return textResult(pausedFor(pauseAfter(unclear)), true);
  if (err instanceof CodeNeededError || err instanceof MfaRequiredError) {
    return signInAnswer(
      env,
      origin,
      "Wilma ended the session and asks for a two-step verification code to log in again, and no authenticator key is saved on this server.",
    );
  }
  if (loginRefused(err)) {
    return signInAnswer(
      env,
      origin,
      /OTP|verification/i.test(err.message)
        ? "Wilma rejected the two-step code made from the saved authenticator key; the key may be wrong."
        : "Wilma rejected the saved login (the password may have changed).",
    );
  }
  if (err instanceof AuthenticationError) {
    return textResult(
      "Someone logged out of Wilma while this was running, so there's no answer. The login is still saved: asking again logs in to Wilma again and ends the user's session in the browser, so wait while they use Wilma there.",
      true,
    );
  }
  if (err instanceof LoginBlockedError) {
    return textResult(
      `${err.message}.\nThis Wilma refused the server's network before the password was sent. Don't retry: tell the user what this says.`,
      true,
    );
  }
  if (err instanceof CredentialsUnavailableError) {
    return signInAnswer(env, origin, err.message);
  }
  return textResult(err instanceof Error ? err.message : String(err), true);
}

/** End WilmAI's Wilma session (Wilma's own Log out); the login stays saved. */
export async function logout(env: Env): Promise<boolean> {
  const vault = useWorker(env);
  const { login, version } = await vault.loginWithVersion();
  if (!login) return false;
  return logoutSession(profileOf(login), keysFor(login, version));
}

export type LoginAttempt =
  | { status: "ok"; client: WilmaClient }
  | { status: "code_needed" };

/**
 * Log in from the sign-in page. Without `code`, an account with two-step
 * verification answers "code_needed"; the page then asks for the code (or the
 * setup key) and logs in again with it: authenticator codes don't belong to
 * one login attempt, so a fresh login takes the code the person just read.
 */
export async function tryLogin(
  env: Env,
  profile: WilmaProfile,
  code?: () => Promise<string>,
): Promise<LoginAttempt> {
  useWorker(env);
  try {
    return { status: "ok", client: await WilmaClient.login(profile, code) };
  } catch (err) {
    if (err instanceof MfaRequiredError) return { status: "code_needed" };
    throw err;
  }
}
