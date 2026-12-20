/**
 * The self-hosted server's state, in a Durable Object (vault-do.ts): the Wilma
 * login (address, username, password and, if given, the authenticator setup
 * key), the Wilma session (cookies), sign-ins in progress, one-time sign-in
 * links, the passphrase lockout and rate limits.
 *
 * Wilma has no tokens to hand out: logging in again when Wilma ends a session
 * needs the password, so it's kept, sealed with AES-GCM (TOKEN_ENCRYPTION_KEY,
 * else the generated key) like everything secret here.
 *
 * The vault never talks to Wilma: Wilma requests must leave from the Worker's
 * fetch handler, which runs in Finland (placement doesn't apply to Durable
 * Objects). A plain class over a storage interface, so it's testable in Node.
 */
import type { AuthRequest } from "@cloudflare/workers-oauth-provider";
import { Sealer, UnsealError, constantTimeEqual, randomId } from "./crypto.js";

/** The subset of DurableObjectStorage the vault uses. */
export interface VaultStorage {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  list<T = unknown>(options: { prefix: string }): Promise<Map<string, T>>;
}

/** The Wilma login the tools use. */
export interface WilmaLogin {
  /** e.g. "https://espoo.inschool.fi" */
  baseUrl: string;
  /** The Wilma's name from the school list, when it's listed */
  label?: string;
  username: string;
  password: string;
  /** Authenticator setup key, for accounts with two-step verification */
  totpSecret?: string;
  savedAt: number;
}

/** What the owner may see about the login: never the password or key. */
export interface LoginInfo {
  baseUrl: string;
  label?: string;
  username: string;
  twoStep: "none" | "key" | "code";
  savedAt: number;
}

/** A sign-in in progress on the authorize page or a one-time sign-in page. */
export interface SignInTransaction {
  kind: "authorize" | "signin";
  /** authorize: the parsed OAuth request to complete */
  authRequest?: AuthRequest;
  /**
   * authorize: who's asking, shown on every step. `verified`: the name is a
   * CIMD domain; `known`: the redirect goes to a chat app we know.
   */
  client?: { name: string; verified: boolean; host: string; known: boolean };
  /** SHA-256 of the cookie that binds the sign-in to one browser */
  browser: string;
  stage: "passphrase" | "wilma" | "school" | "mfa";
  /** The Wilma picked so far */
  school?: { url: string; name: string };
  /** stage "school": the Wilmas the search matched */
  choices?: { url: string; name: string }[];
  username?: string;
  /** stage "mfa": the password Wilma accepted, until the code is checked */
  password?: string;
  /** signin: the one-time link's nonce, used up when the sign-in succeeds */
  linkNonce?: string;
  /** Wilma password and code attempts so far */
  attempts: number;
}

export const LIMITS = {
  /** Wrong passphrases from one client (IP) before it's locked out */
  maxFailures: 5,
  lockoutMs: 15 * 60_000,
  /** Sign-ins in progress and one-time links */
  signInMs: 10 * 60_000,
  /** Wilma password and code attempts per sign-in (each one is a Wilma login) */
  maxAttempts: 5,
} as const;

type Expiring = { exp: number; sealed: string };

export type PassphraseResult = { ok: true } | { ok: false; retryAfterMs?: number };

export type RateResult = { ok: true } | { ok: false; retryAfterMs: number };

export class Vault {
  private sealer: Sealer;
  /** Passphrase checks run one at a time: parallel wrong guesses must each count */
  private passphraseQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private storage: VaultStorage,
    private secrets: {
      passphrase?: string;
      /** The key, or a loader for the generated one */
      encryptionKey?: string | (() => Promise<string | undefined>);
    },
    private now: () => number = Date.now,
  ) {
    this.sealer = new Sealer(secrets.encryptionKey);
  }

  // ── Owner passphrase ──────────────────────────────

  /**
   * Constant-time check; 5 failures lock that client out for 15 minutes.
   * Per client (a hash of the IP), so nobody can lock the owner out.
   */
  checkPassphrase(input: string, client = ""): Promise<PassphraseResult> {
    // The comparison awaits WebCrypto, which lets other requests in between
    // reading the failure count and writing it back.
    const run = this.passphraseQueue.then(() => this.checkPassphraseNow(input, client));
    this.passphraseQueue = run.catch(() => undefined);
    return run;
  }

  private async checkPassphraseNow(input: string, client: string): Promise<PassphraseResult> {
    const key = `passphrase:${client}`;
    const now = this.now();
    const saved = await this.storage.get<{ failures: number; lockedUntil?: number; exp: number }>(
      key,
    );
    // Failures older than the lockout window don't count any more
    const state = saved && saved.exp > now ? saved : { failures: 0, lockedUntil: undefined };
    if (state.lockedUntil && state.lockedUntil > now) {
      return { ok: false, retryAfterMs: state.lockedUntil - now };
    }
    const passphrase = this.secrets.passphrase;
    if (passphrase && (await constantTimeEqual(input, passphrase))) {
      await this.storage.delete(key);
      return { ok: true };
    }
    const failures = (state.lockedUntil ? 0 : state.failures) + 1;
    await this.sweep("passphrase:");
    if (failures >= LIMITS.maxFailures) {
      const lockedUntil = now + LIMITS.lockoutMs;
      await this.storage.put(key, { failures: 0, lockedUntil, exp: lockedUntil });
      return { ok: false, retryAfterMs: LIMITS.lockoutMs };
    }
    await this.storage.put(key, { failures, exp: now + LIMITS.lockoutMs });
    return { ok: false };
  }

  // ── Rate limits ───────────────────────────────────

  /** Counts one event in `bucket`; refused once `limit` is reached within the window. */
  async rateLimit(bucket: string, limit: number, windowMs: number): Promise<RateResult> {
    const key = `rate:${bucket}`;
    const now = this.now();
    const rec = await this.storage.get<{ count: number; exp: number }>(key);
    const current = rec && rec.exp > now ? rec : { count: 0, exp: now + windowMs };
    if (current.count >= limit) return { ok: false, retryAfterMs: current.exp - now };
    await this.sweep("rate:");
    await this.storage.put(key, { count: current.count + 1, exp: current.exp });
    return { ok: true };
  }

  // ── The Wilma login ───────────────────────────────

  /** The login; null when there's none or it can't be opened (the key changed). */
  async loadLogin(): Promise<WilmaLogin | null> {
    const sealed = await this.storage.get<string>("login");
    if (!sealed) return null;
    try {
      return await this.sealer.open<WilmaLogin>("login", sealed);
    } catch (err) {
      if (!(err instanceof UnsealError)) throw err;
      // Sealed under another key: useless now, sign in again
      await this.clearLogin();
      return null;
    }
  }

  /** The login without its secrets, for pages and the account tool. */
  async loginInfo(): Promise<LoginInfo | null> {
    const login = await this.loadLogin();
    if (!login) return null;
    return {
      baseUrl: login.baseUrl,
      ...(login.label && { label: login.label }),
      username: login.username,
      twoStep: login.totpSecret ? "key" : ((await this.storage.get<boolean>("two-step")) ? "code" : "none"),
      savedAt: login.savedAt,
    };
  }

  /**
   * Saves a login Wilma just accepted, with the session it made (so the first
   * tool call needs no second login, nor a second code). `twoStep`: the
   * account asked for a code, whether or not a setup key was given.
   */
  async saveLogin(login: Omit<WilmaLogin, "savedAt">, session: string, twoStep: boolean): Promise<void> {
    await this.storage.put(
      "login",
      await this.sealer.seal("login", { ...login, savedAt: this.now() } satisfies WilmaLogin),
    );
    await this.storage.put("two-step", twoStep);
    await this.storage.put("login-version", ((await this.storage.get<number>("login-version")) ?? 0) + 1);
    await this.saveSession(session);
  }

  async clearLogin(): Promise<void> {
    await this.storage.delete("login");
    await this.storage.delete("two-step");
    await this.storage.delete("session");
    await this.storage.put("login-version", ((await this.storage.get<number>("login-version")) ?? 0) + 1);
  }

  /** Changes whenever the login is saved or cleared: clients made from an older one are dropped. */
  async loginVersion(): Promise<number> {
    return (await this.storage.get<number>("login-version")) ?? 0;
  }

  // ── The Wilma session (WilmaClient.exportSession) ──

  async loadSession(): Promise<string | null> {
    const sealed = await this.storage.get<string>("session");
    if (!sealed) return null;
    try {
      return await this.sealer.open<string>("session", sealed);
    } catch (err) {
      if (!(err instanceof UnsealError)) throw err;
      await this.storage.delete("session");
      return null;
    }
  }

  async saveSession(state: string): Promise<void> {
    await this.storage.put("session", await this.sealer.seal("session", state));
  }

  async removeSession(): Promise<void> {
    await this.storage.delete("session");
  }

  // ── Sign-ins in progress ──────────────────────────

  async putSignIn(id: string, tx: SignInTransaction): Promise<void> {
    await this.putExpiring(`tx:${id}`, tx, LIMITS.signInMs);
  }

  getSignIn(id: string): Promise<SignInTransaction | null> {
    return this.getExpiring<SignInTransaction>(`tx:${id}`);
  }

  async deleteSignIn(id: string): Promise<void> {
    await this.storage.delete(`tx:${id}`);
  }

  // ── One-time sign-in links ────────────────────────

  /** A single-use nonce for a sign-in link, valid for 10 minutes. */
  async issueLinkNonce(): Promise<{ nonce: string; exp: number }> {
    const nonce = randomId();
    const exp = this.now() + LIMITS.signInMs;
    await this.sweep("link:");
    await this.storage.put(`link:${nonce}`, { exp });
    return { nonce, exp };
  }

  /** True while the nonce is unexpired and unused. */
  async peekLinkNonce(nonce: string): Promise<boolean> {
    const rec = await this.storage.get<{ exp: number }>(`link:${nonce}`);
    return !!rec && rec.exp > this.now();
  }

  /** True once per unexpired nonce. */
  async consumeLinkNonce(nonce: string): Promise<boolean> {
    const rec = await this.storage.get<{ exp: number }>(`link:${nonce}`);
    if (!rec) return false;
    await this.storage.delete(`link:${nonce}`);
    return rec.exp > this.now();
  }

  // ── Expiring sealed records ───────────────────────

  private async putExpiring(key: string, value: unknown, ttlMs: number): Promise<void> {
    await this.sweep(key.startsWith("tx:") ? "tx:" : key);
    const rec: Expiring = { exp: this.now() + ttlMs, sealed: await this.sealer.seal(key, value) };
    await this.storage.put(key, rec);
  }

  private async getExpiring<T>(key: string): Promise<T | null> {
    const rec = await this.storage.get<Expiring>(key);
    if (!rec) return null;
    if (rec.exp <= this.now()) {
      await this.storage.delete(key);
      return null;
    }
    try {
      return await this.sealer.open<T>(key, rec.sealed);
    } catch (err) {
      if (!(err instanceof UnsealError)) throw err;
      await this.storage.delete(key);
      return null;
    }
  }

  /** Deletes expired records under a prefix, so abandoned sign-ins don't pile up. */
  private async sweep(prefix: string): Promise<void> {
    const now = this.now();
    for (const [key, rec] of await this.storage.list<{ exp?: number }>({ prefix })) {
      if (typeof rec?.exp === "number" && rec.exp <= now) await this.storage.delete(key);
    }
  }
}
