/**
 * Wilma on the Worker: the copied WilmAI tool layer (src/vendor/wilmai) running
 * on @wilm-ai/wilma-client/core, with
 *  - the Workers transport (Finland-only, see transport.ts) as the default,
 *  - the vault as the session store, so every app connected to this Worker
 *    (ChatGPT, Muse, Claude…) shares one Wilma session instead of each login
 *    ending the others',
 *  - two-step codes made from the saved authenticator key, or, without one, a
 *    one-time sign-in link for the person.
 */
import {
  AuthenticationError,
  CredentialsUnavailableError,
  LoginBlockedError,
  MfaRequiredError,
  WilmaClient,
  isHtmlResponse,
  setDefaultTransport,
  setExternalFetcher,
  type WilmaProfile,
} from "@wilm-ai/wilma-client/core";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { Sealer } from "./crypto.js";
import { allowedColos, encryptionKey, vaultOf, type Env, type VaultStub } from "./env.js";
import { createSignInLink } from "./signin-link.js";
import { totpCode } from "./totp.js";
import { outsideFinland, workersTransport } from "./transport.js";
import { LIMITS, type WilmaLogin } from "./vault.js";
import {
  WilmaAccess,
  logoutSession,
  useSessionStore,
  type AccessAccount,
} from "./vendor/wilmai/agent-data.js";
import { textResult } from "./vendor/wilmai/mcp-tools.js";
import type { SessionKeys } from "./vendor/wilmai/session-keys.js";

/** A two-step code is needed and no authenticator key is saved: only the person can give one. */
export class CodeNeededError extends Error {
  constructor() {
    super("Wilma asks for a two-step verification code");
    this.name = "CodeNeededError";
  }
}

/**
 * Files that bulletins link to on other sites, fetched like a signed-out
 * browser: no Wilma cookies, redirects followed. `global_fetch_strictly_public`
 * keeps fetch() off private and internal addresses. A web page instead of a
 * file is "not a file" (null), as in the Node client.
 */
async function fetchExternalFile(url: string): Promise<Response | null> {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const response = await fetch(parsed, { redirect: "follow", headers: { Accept: "*/*" } });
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
 * Called for each request: all of them use the same transport and the one
 * vault, so module-level settings are safe to share within an isolate.
 */
export function useWorker(env: Env): VaultStub {
  setDefaultTransport(workersTransport(allowedColos(env)));
  setExternalFetcher(fetchExternalFile);
  const vault = vaultOf(env);
  useSessionStore({
    load: () => vault.loadSession(),
    save: (_key, state) => vault.saveSession(state),
    remove: () => vault.removeSession(),
  });
  return vault;
}

/** One login, so one session label; the pool key changes with each saved login. */
function keysFor(version: number): SessionKeys {
  return { sessionKey: "owner", poolKey: `owner|${version}` };
}

function profileOf(login: WilmaLogin): WilmaProfile {
  return { baseUrl: login.baseUrl, username: login.username, password: login.password };
}

function mfaFor(login: WilmaLogin) {
  const key = login.totpSecret;
  return key
    ? () => totpCode(key)
    : async (): Promise<string> => {
        throw new CodeNeededError();
      };
}

/**
 * A sign-in page on this Worker, as a tool answer: the person opens it, signs
 * in to Wilma there, and asks again. Their password never goes through the chat.
 */
async function signInAnswer(env: Env, origin: string, reason: string): Promise<CallToolResult> {
  const link = await createSignInLink(vaultOf(env), new Sealer(() => encryptionKey(env)), origin);
  return textResult(
    [
      reason,
      `Ask the user to open this sign-in page (valid ${LIMITS.signInMs / 60_000} minutes) and log in to Wilma there:`,
      link,
      "Then try again. Never ask the user to type their Wilma password or a verification code into the chat.",
    ].join("\n"),
    true,
  );
}

/**
 * Run a tool with Wilma access (ToolHost.withAccess for the copied tools),
 * turning what can go wrong into answers the assistant can act on.
 */
export async function withAccess(
  env: Env,
  origin: string,
  run: (access: WilmaAccess) => Promise<CallToolResult>,
): Promise<CallToolResult> {
  const vault = useWorker(env);
  const [login, version] = await Promise.all([vault.loadLogin(), vault.loginVersion()]);
  if (!login) return signInAnswer(env, origin, "Nobody has logged in to Wilma on this server yet.");
  const account: AccessAccount = {
    profile: profileOf(login),
    keys: keysFor(version),
    mfa: mfaFor(login),
    label: login.label ?? null,
  };
  try {
    return await run(new WilmaAccess(account));
  } catch (err) {
    return errorAnswer(env, origin, err);
  }
}

export async function errorAnswer(env: Env, origin: string, err: unknown): Promise<CallToolResult> {
  const away = outsideFinland(err);
  if (away) return textResult(away.message, true);
  if (err instanceof CodeNeededError || err instanceof MfaRequiredError) {
    return signInAnswer(
      env,
      origin,
      "Wilma ended the session and asks for a two-step verification code to log in again, and no authenticator key is saved on this server.",
    );
  }
  if (err instanceof AuthenticationError) {
    return signInAnswer(
      env,
      origin,
      /OTP|verification/i.test(err.message)
        ? "Wilma rejected the two-step code made from the saved authenticator key; the key may be wrong."
        : "Wilma rejected the saved login (the password may have changed).",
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
  const [login, version] = await Promise.all([vault.loadLogin(), vault.loginVersion()]);
  if (!login) return false;
  return logoutSession(profileOf(login), keysFor(version));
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
