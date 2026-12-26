/**
 * The self-hosted server's state, in a Durable Object (vault-do.ts): the Wilma
 * login (address, username, password and, if given, the authenticator setup
 * key), the Wilma session (cookies), sign-ins in progress, one-time sign-in
 * links, the PIN lockout and rate limits.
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
import { finnishDateString, finnishIsoString } from "@wilm-ai/wilma-client/core";
import { Sealer, UnsealError, constantTimeEqual, randomId } from "./crypto.js";
import { CODE_MS } from "./totp.js";
import { sessionKeyV2 } from "./vendor/wilmai/session-keys.js";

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

/** An application for leave that was started for a child. */
export interface LeaveSent {
  /** Names it when it ends. Two can have the same time when the login was forgotten in between. */
  id: string;
  /** Finnish time to the second, which names it to the user */
  at: string;
  /** Wilma has it. False also while it's being sent, and for good when nobody knows. */
  sent: boolean;
}

/** `last`: the one that holds it back. `loginChanged`: the login isn't the one that the call began with. */
export type LeaveClaim = { ok: true; id: string } | { ok: false; last: LeaveSent | null; loginChanged?: true };

/** A sign-in in progress on the authorize page or a one-time sign-in page. */
export interface SignInTransaction {
  kind: "authorize" | "signin";
  authRequest?: AuthRequest;
  /**
   * authorize: who's asking. `assistant`: the one that people go back to, when
   * we know the address; `name`: what the app calls itself, or its verified domain.
   */
  client?: { name: string; host: string; assistant?: string; ownComputer: boolean };
  /** stage "pin": the PIN is digits only, so phones show a number pad */
  pinDigits?: boolean;
  /** SHA-256 of the cookie that binds the sign-in to one browser */
  browser: string;
  /** The PIN, which school, its Wilma's username and password, the two-step code */
  stage: "pin" | "school" | "wilma" | "mfa";
  /** From stage "wilma" on */
  school?: { url: string; name: string };
  /** stage "school": the Wilmas the search matched, to pick from */
  choices?: { url: string; name: string }[];
  username?: string;
  /** stage "mfa": the password Wilma accepted, until the code is checked */
  password?: string;
  /** signin: the one-time link's nonce, used up when the sign-in succeeds. Without one, it was started in Settings. */
  linkNonce?: string;
  /** signin: logs in again to the saved account, so only the password is asked */
  renews?: boolean;
}

/** Where a sign-in is: a request may take long, and another one may move it on meanwhile. */
export type SignInStep = Pick<SignInTransaction, "stage" | "school">;
export const sameStep = (a: SignInStep, b: SignInStep): boolean => a.stage === b.stage && a.school?.url === b.school?.url;

export const LIMITS = {
  /** Wrong PINs from one client (IP) before it's locked out */
  maxFailures: 5,
  lockoutMs: 15 * 60_000,
  /**
   * Wrong PINs from everyone before every PIN is refused for 24 hours from
   * the first: guesses spread over many addresses still run out. Apps
   * already connected keep working, and changing OWNER_PIN starts over.
   */
  maxFailuresPerDay: 50,
  dayMs: 86_400_000,
  /** A shorter OWNER_PIN is refused, like a missing one */
  minPinLength: 4,
  /** Sign-ins in progress and one-time links */
  signInMs: 15 * 60_000,
  /** Wilma logins (password or code) per sign-in, and per one-time link */
  maxAttempts: 5,
  /** Wilma logins from the sign-in pages, all sign-ins together */
  maxLoginsPerWindow: 10,
  loginWindowMs: 15 * 60_000,
  /** One-time sign-in links made per hour */
  maxLinksPerHour: 30,
  /** Expired records are swept at most this often per prefix */
  sweepEveryMs: 10 * 60_000,
  /**
   * A tool call that needs the saved password to log in holds the turn this
   * long; others meanwhile are told to try again, so a refused password isn't
   * tried by every call in flight (toolAccount says which take no turn)
   */
  toolLoginMs: 30_000,
  /** No tool logs in for this long after Wilma's answer to a two-step code said neither yes nor no, or it asked for fewer logins (429) */
  loginPauseMs: 10 * 60_000,
  /** A disconnected app's grant id is refused this long: a grant lives 60 days unused */
  revokedMs: 61 * 86_400_000,
} as const;

type Expiring = { exp: number; sealed: string };

/** A rate limit's record. Version 0.6.0 and older know no `times`, and still find their `count` here after a rollback. */
type Counted = { times?: number[]; count: number; exp: number };

export type PinResult =
  | { ok: true }
  | { ok: false; reason: "wrong" | "unset" }
  | { ok: false; reason: "locked" | "locked-for-all"; retryAfterMs: number };

export type RateResult = { ok: true } | { ok: false; retryAfterMs: number };

export type AttemptResult = { ok: true } | { ok: false; scope: "signin" | "server"; retryAfterMs: number };

export type ToolLoginResult = { ok: true } | { ok: false; reason: "login-busy" | "login-rejected" } | { ok: false; reason: "login-paused"; retryAfterMs: number };

/** `step`: which 30 seconds the code is of, counted from 1970 as authenticators do */
export type CodeResult = { ok: true; step: number } | { ok: false; step: number; retryAfterMs: number };

/**
 * The PIN keyed with the encryption key: storage or a cookie holding it
 * doesn't give the PIN away to a 10,000-guess search.
 */
export async function pinFingerprint(sealer: Sealer, pin: string): Promise<string> {
  return (await sealer.sign(`owner-pin:${pin}`)).split(".")[1];
}

export class Vault {
  private sealer: Sealer;
  /**
   * Counters change one at a time: the PIN comparison awaits WebCrypto,
   * which lets other requests in between reading a count and writing it back.
   */
  private queue: Promise<unknown> = Promise.resolve();
  private lastSweep = new Map<string, number>();

  constructor(
    private storage: VaultStorage,
    private secrets: {
      pin?: string;
      /** The key, or a loader for the generated one */
      encryptionKey?: string | (() => Promise<string | undefined>);
    },
    private now: () => number = Date.now,
  ) {
    this.sealer = new Sealer(secrets.encryptionKey);
  }

  // ── Owner PIN ─────────────────────────────────────

  private serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /**
   * Constant-time check. 5 failures, each within 15 minutes of the one before,
   * lock that client (a hash of the IP) out for 15 minutes, so one network can't lock the owner out; 50 failures from
   * everyone together refuse every PIN for 24 hours. Only the Cloudflare
   * account can change OWNER_PIN, so a new PIN clears the counters: the
   * owner's way out of a lockout someone else caused.
   */
  checkPin(input: string, client = ""): Promise<PinResult> {
    return this.serial(() => this.checkPinNow(input, client));
  }

  private async checkPinNow(input: string, client: string): Promise<PinResult> {
    const pin = this.secrets.pin;
    if (!pin || pin.length < LIMITS.minPinLength) return { ok: false, reason: "unset" };
    await this.resetIfPinChanged(pin);
    const key = `pin:${client}`;
    const now = this.now();
    // Every wrong PIN of the last 24 hours, so the 50 hold over any 24 hours
    const recent = ((await this.storage.get<number[]>("pin-fails")) ?? []).filter((t) => t > now - LIMITS.dayMs);
    if (recent.length >= LIMITS.maxFailuresPerDay) {
      return { ok: false, reason: "locked-for-all", retryAfterMs: recent[0] + LIMITS.dayMs - now };
    }
    const saved = await this.storage.get<{ failures: number; lockedUntil?: number; exp: number }>(
      key,
    );
    // Failures older than the lockout window don't count any more
    const state = saved && saved.exp > now ? saved : { failures: 0, lockedUntil: undefined };
    if (state.lockedUntil && state.lockedUntil > now) {
      return { ok: false, reason: "locked", retryAfterMs: state.lockedUntil - now };
    }
    if (await constantTimeEqual(input, pin)) {
      await this.storage.delete(key);
      return { ok: true };
    }
    await this.storage.put("pin-fails", [...recent, now]);
    const failures = (state.lockedUntil ? 0 : state.failures) + 1;
    await this.sweep("pin:");
    if (failures >= LIMITS.maxFailures) {
      const lockedUntil = now + LIMITS.lockoutMs;
      await this.storage.put(key, { failures: 0, lockedUntil, exp: lockedUntil });
      return { ok: false, reason: "locked", retryAfterMs: LIMITS.lockoutMs };
    }
    await this.storage.put(key, { failures, exp: now + LIMITS.lockoutMs });
    return { ok: false, reason: "wrong" };
  }

  /** A new PIN also moves the Settings epoch on (Settings cookies carry the PIN's fingerprint too). */
  private async resetIfPinChanged(pin: string): Promise<void> {
    const fingerprint = await pinFingerprint(this.sealer, pin);
    const saved = await this.storage.get<string>("pin-fingerprint");
    if (saved === fingerprint) return;
    if (saved !== undefined) {
      for (const key of (await this.storage.list({ prefix: "pin:" })).keys()) await this.storage.delete(key);
      await this.storage.delete("pin-fails");
      await this.bumpSettingsEpoch();
    }
    await this.storage.put("pin-fingerprint", fingerprint);
  }

  // ── Settings sessions ─────────────────────────────

  /** Settings cookies carry this; Close settings and a new PIN move it on, which closes every open page. */
  async settingsEpoch(): Promise<number> {
    return (await this.storage.get<number>("settings-epoch")) ?? 0;
  }

  async bumpSettingsEpoch(): Promise<void> {
    await this.storage.put("settings-epoch", (await this.settingsEpoch()) + 1);
  }

  // ── Disconnected apps ─────────────────────────────

  /**
   * A grant the owner disconnected. The OAuth library's revoke can lose to a
   * token refresh that started before it, which writes the grant back; /mcp
   * refuses these ids whatever the library still holds.
   */
  async markGrantRevoked(grantId: string): Promise<void> {
    await this.sweep("revoked:");
    await this.storage.put(`revoked:${grantId}`, { exp: this.now() + LIMITS.revokedMs });
  }

  async grantRevoked(grantId: string): Promise<boolean> {
    const rec = await this.storage.get<{ exp: number }>(`revoked:${grantId}`);
    return !!rec && rec.exp > this.now();
  }

  // ── Rate limits ───────────────────────────────────

  /** Counts one event in `bucket`; refused while there were `limit` of them in the last `windowMs`. */
  rateLimit(bucket: string, limit: number, windowMs: number): Promise<RateResult> {
    return this.serial(async () => {
      const times = await this.timesOf(bucket, windowMs);
      const now = this.now();
      if (times.length >= limit) return { ok: false, retryAfterMs: times[times.length - limit] + windowMs - now };
      await this.sweep("rate:");
      await this.putTimes(bucket, [...times, now], windowMs);
      return { ok: true };
    });
  }

  // ── Applications for leave ────────────────────────

  /**
   * Takes the turn to send one application for `who` (a child), kept
   * until settleLeave says how it ended. Refused while the last one's outcome
   * isn't known, or on the day it was sent, unless `lookedAfter` names it: the
   * user has looked in Wilma since. It then counts once. Refused also when the
   * login was forgotten or replaced since `login`, its version when the call began.
   */
  claimLeave(who: string, login: number, lookedAfter?: string): Promise<LeaveClaim> {
    return this.serial(async () => {
      if ((await this.loginVersion()) !== login) return { ok: false, last: null, loginChanged: true };
      const noted = await this.leaveNotes(who);
      const last = noted.at(-1) ?? null;
      const now = new Date(this.now());
      const at = finnishIsoString(now);
      const holds = lookedAfter === undefined ? last && (!last.sent || last.at.startsWith(finnishDateString(now))) : last?.at !== lookedAfter;
      if (holds || last?.at === at) return { ok: false, last };
      const id = crypto.randomUUID();
      await this.storage.put<LeaveSent[]>(`leave:${who}`, [...noted, { id, at, sent: false }]);
      return { ok: true, id };
    });
  }

  /**
   * How the application claimed as `id` ended: Wilma has it, or nothing was
   * sent. Not called when nobody knows. The ones before it are kept until one
   * was sent: when it's refused, the last of them holds the next one back again.
   */
  settleLeave(who: string, id: string, sent: boolean): Promise<void> {
    return this.serial(async () => {
      const noted = await this.leaveNotes(who);
      const i = noted.findIndex((n) => n.id === id);
      if (i === -1) return;
      const left = sent ? [{ ...noted[i], sent }, ...noted.slice(i + 1)] : noted.toSpliced(i, 1);
      if (left.length) await this.storage.put<LeaveSent[]>(`leave:${who}`, left);
      else await this.storage.delete(`leave:${who}`);
    });
  }

  private async leaveNotes(who: string): Promise<LeaveSent[]> {
    return (await this.storage.get<LeaveSent[]>(`leave:${who}`)) ?? [];
  }

  /**
   * Reserves one Wilma login from a sign-in page before it's made, so parallel
   * requests can't run more than the limits: 5 per sign-in, 5 per one-time
   * link (across the sign-ins it opens), 10 in any 15 minutes for the server.
   */
  reserveWilmaLogin(signIn: string, linkNonce?: string): Promise<AttemptResult> {
    return this.serial(async () => {
      const now = this.now();
      const buckets: { key: string; limit: number; windowMs: number; scope: "signin" | "server" }[] = [
        { key: `login:tx:${signIn}`, limit: LIMITS.maxAttempts, windowMs: LIMITS.signInMs, scope: "signin" },
        ...(linkNonce
          ? [{ key: `login:link:${linkNonce}`, limit: LIMITS.maxAttempts, windowMs: LIMITS.signInMs, scope: "signin" as const }]
          : []),
        { key: "login:all", limit: LIMITS.maxLoginsPerWindow, windowMs: LIMITS.loginWindowMs, scope: "server" },
      ];
      const times = await Promise.all(buckets.map((b) => this.timesOf(b.key, b.windowMs)));
      const full = buckets.findIndex((b, i) => times[i].length >= b.limit);
      if (full >= 0) {
        const { scope, limit, windowMs } = buckets[full];
        return { ok: false, scope, retryAfterMs: times[full][times[full].length - limit] + windowMs - now };
      }
      await this.sweep("rate:");
      for (const [i, b] of buckets.entries()) await this.putTimes(b.key, [...times[i], now], b.windowMs);
      return { ok: true };
    });
  }

  /**
   * When the bucket's events of the last `windowMs` were. Up to version 0.6.0
   * only their number was kept: those count as made as late as they can have
   * been, so that the limit holds across the update too.
   */
  private async timesOf(bucket: string, windowMs: number): Promise<number[]> {
    const now = this.now();
    const rec = await this.storage.get<Counted>(`rate:${bucket}`);
    let times = rec?.times;
    if (rec && !times) {
      times = Array<number>(rec.count).fill(Math.min(rec.exp, now));
      await this.putTimes(bucket, times, windowMs);
    }
    return (times ?? []).filter((t) => t > now - windowMs);
  }

  private async putTimes(bucket: string, times: number[], windowMs: number): Promise<void> {
    await this.storage.put<Counted>(`rate:${bucket}`, { times, count: times.length, exp: times.at(-1)! + windowMs });
  }

  // ── The Wilma login ───────────────────────────────

  /**
   * The login; null when there's none or it can't be opened. A login sealed
   * under another key is kept: putting the old key back recovers it, and the
   * next sign-in replaces it.
   */
  async loadLogin(): Promise<WilmaLogin | null> {
    const sealed = await this.storage.get<string>("login");
    if (!sealed) return null;
    try {
      return await this.sealer.open<WilmaLogin>("login", sealed);
    } catch (err) {
      if (!(err instanceof UnsealError)) throw err;
      return null;
    }
  }

  /**
   * The login and the version it was saved as, read together: a save between
   * two separate reads would pair the old password with the new version, and
   * Wilma refusing the old one would then flag the new login.
   */
  loginWithVersion(): Promise<{ login: WilmaLogin | null; version: number }> {
    return this.serial(async () => {
      const sealed = await this.storage.get<string>("login");
      const version = (await this.storage.get<number>("login-version")) ?? 0;
      if (!sealed) return { login: null, version };
      try {
        return { login: await this.sealer.open<WilmaLogin>("login", sealed), version };
      } catch (err) {
        if (!(err instanceof UnsealError)) throw err;
        return { login: null, version };
      }
    });
  }

  /**
   * A tool call's turn to log in to Wilma with the saved login (`version`):
   * one at a time, none during a pause, and none once Wilma has refused it. The
   * sign-in pages have their own limits (reserveWilmaLogin).
   */
  claimToolLogin(version: number): Promise<ToolLoginResult> {
    return this.serial(async () => {
      if ((await this.storage.get<number>("login-rejected")) === version) return { ok: false, reason: "login-rejected" };
      const now = this.now();
      const pause = await this.storage.get<{ version: number; until: number }>("login-pause");
      if (pause?.version === version && pause.until > now) return { ok: false, reason: "login-paused", retryAfterMs: pause.until - now };
      // One turn per saved login: a newer login's turn mustn't free an older one's
      const key = `tool-login:${version}`;
      const held = await this.storage.get<{ exp: number }>(key);
      if (held && held.exp > now) return { ok: false, reason: "login-busy" };
      await this.sweep("tool-login:");
      await this.storage.put(key, { exp: now + LIMITS.toolLoginMs });
      return { ok: true };
    });
  }

  /**
   * The two-step code a login with the saved setup key may send now. Wilma
   * takes a code once, so each is given to one login only; not ok when the
   * current one has been given already, until the next. The login keeps its
   * turn until its code runs out, also while it waits for one.
   */
  claimCode(version: number): Promise<CodeResult> {
    return this.serial(async () => {
      const key = `tool-login:${version}`;
      const held = await this.storage.get<{ exp: number; step?: number }>(key);
      const now = this.now();
      const step = Math.floor(now / CODE_MS);
      const ok = (held?.step ?? 0) < step;
      const next = (step + 1) * CODE_MS;
      await this.storage.put(key, { exp: Math.max(held?.exp ?? 0, ok ? next : next + CODE_MS), step });
      return ok ? { ok, step } : { ok, step, retryAfterMs: next - now };
    });
  }

  /** A login is saved but loadLogin can't open it: the encryption key changed. */
  async loginUnreadable(): Promise<boolean> {
    return !!(await this.storage.get<string>("login")) && !(await this.loadLogin());
  }

  /**
   * Wilma's answer to this saved login's two-step code was unclear, or it asked
   * for fewer logins, or was away: the login is kept, but not tried again at
   * every call. A newer login's pause stays, and one that lasts longer already.
   */
  pauseToolLogins(version: number, ms: number): Promise<void> {
    return this.serial(async () => {
      const held = await this.storage.get<{ version: number; until: number }>("login-pause");
      const until = this.now() + ms;
      if (held && (held.version > version || (held.version === version && held.until >= until))) return;
      await this.storage.put("login-pause", { version, until });
    });
  }

  /**
   * Wilma refused this saved login (`version`): tools stop logging in with it,
   * which could lock the account, until a sign-in saves a new one.
   */
  async markLoginRejected(version: number): Promise<void> {
    await this.storage.put("login-rejected", version);
  }

  async loginRejected(version: number): Promise<boolean> {
    return (await this.storage.get<number>("login-rejected")) === version;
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
   * The session is stored with the login so the next tool call continues it
   * instead of logging in again, which would end it and ask for another code.
   * `twoStep`: the account requires a code, whether or not `totpSecret` is set.
   */
  saveLogin(login: Omit<WilmaLogin, "savedAt">, session: string, twoStep: boolean): Promise<void> {
    // One at a time with loginWithVersion, so a reader sees all of it or none
    return this.serial(() => this.saveLoginNow(login, session, twoStep));
  }

  /**
   * A sign-in's login: uses up its one-time link, if it has one, finishes the
   * sign-in (deletes it) and saves, in one turn. False, saving nothing, when the
   * link or the sign-in is gone: another request finished it, or another login
   * or Forget deleted it while Wilma answered.
   */
  saveLoginFor(signIn: string, login: Omit<WilmaLogin, "savedAt">, session: string, twoStep: boolean, linkNonce?: string): Promise<boolean> {
    return this.serial(async () => {
      if (linkNonce && !(await this.peekLinkNonce(linkNonce))) return false;
      if (!(await this.storage.delete(`tx:${signIn}`))) return false;
      await this.saveLoginNow(login, session, twoStep);
      return true;
    });
  }

  /** Unused sign-in links end too: one opened before there was a login would go on without the PIN. */
  private async saveLoginNow(login: Omit<WilmaLogin, "savedAt">, session: string, twoStep: boolean): Promise<void> {
    const sealed = await this.sealer.seal("login", { ...login, savedAt: this.now() } satisfies WilmaLogin);
    await this.deleteAll("link:");
    await this.storage.put("login", sealed);
    await this.storage.put("two-step", twoStep);
    await this.storage.put("login-version", ((await this.storage.get<number>("login-version")) ?? 0) + 1);
    await this.storage.put("session", await this.sealer.seal("session", session));
  }

  clearLogin(): Promise<void> {
    return this.serial(() => this.clearLoginNow());
  }

  private async clearLoginNow(): Promise<void> {
    await this.storage.delete("login");
    await this.storage.delete("two-step");
    await this.storage.delete("session");
    await this.storage.put("login-version", ((await this.storage.get<number>("login-version")) ?? 0) + 1);
  }

  /**
   * Settings' Forget: the login, plus everything that could still bring a
   * password back or start a sign-in: sign-ins in progress (one at the code
   * step holds the password) and unused sign-in links. And when leave was
   * applied for, which names the child by its number.
   */
  forgetLogin(): Promise<void> {
    return this.serial(async () => {
      await this.clearLoginNow();
      await this.storage.delete("login-rejected");
      await this.deleteAll("tx:");
      await this.deleteAll("link:");
      await this.deleteAll("leave:");
    });
  }

  private async deleteAll(prefix: string): Promise<void> {
    for (const key of (await this.storage.list({ prefix })).keys()) await this.storage.delete(key);
  }

  /** Changes whenever the login is saved or cleared: clients made from an older one are dropped. */
  async loginVersion(): Promise<number> {
    return (await this.storage.get<number>("login-version")) ?? 0;
  }

  // ── The Wilma session (serialized cookie jar) ──
  //
  // It's the saved login's, and `account` (sessionKeyV2) says whose session a
  // tool call means: one in flight while the owner saves another account's
  // login can't put its session in the new one's place, go on with the new
  // one's or remove it, and one in flight during Forget can't put its own back.
  // The account and not the login's version: Wilma ends an account's older
  // sessions, so of the same account the newest is right, whichever login made it.

  private async isSavedAccount(account: string): Promise<boolean> {
    const login = await this.loadLogin();
    return !!login && sessionKeyV2(login.baseUrl, login.username) === account;
  }

  loadSession(account: string): Promise<string | null> {
    return this.serial(async () => {
      const sealed = await this.storage.get<string>("session");
      if (!sealed || !(await this.isSavedAccount(account))) return null;
      try {
        return await this.sealer.open<string>("session", sealed);
      } catch (err) {
        if (!(err instanceof UnsealError)) throw err;
        await this.storage.delete("session");
        return null;
      }
    });
  }

  saveSession(account: string, state: string): Promise<void> {
    return this.serial(async () => {
      if (await this.isSavedAccount(account)) await this.storage.put("session", await this.sealer.seal("session", state));
    });
  }

  removeSession(account: string): Promise<void> {
    return this.serial(async () => {
      if (await this.isSavedAccount(account)) await this.storage.delete("session");
    });
  }

  // ── Sign-ins in progress ──────────────────────────

  /** A new sign-in; its later steps go through updateSignIn. */
  async putSignIn(id: string, tx: SignInTransaction): Promise<void> {
    await this.putExpiring(`tx:${id}`, tx, LIMITS.signInMs);
  }

  getSignIn(id: string): Promise<SignInTransaction | null> {
    return this.getExpiring<SignInTransaction>(`tx:${id}`);
  }

  /**
   * A later step of a sign-in, saved only while it's still at the stage and
   * school the request loaded: a slow request must not bring a finished sign-in
   * back, nor undo a step made meanwhile, such as picking another school. Each step renews the sign-in's 15 minutes,
   * also when they ran out while the request was under way.
   */
  updateSignIn(id: string, tx: SignInTransaction, loaded: SignInStep): Promise<boolean> {
    return this.serial(async () => {
      const saved = await this.getExpiring<SignInTransaction>(`tx:${id}`, true);
      if (!saved || !sameStep(saved, loaded)) return false;
      await this.putExpiring(`tx:${id}`, tx, LIMITS.signInMs);
      return true;
    });
  }

  /** True for the one call that removed it: a sign-in finishes once, however many requests reach the end. */
  deleteSignIn(id: string): Promise<boolean> {
    return this.serial(() => this.storage.delete(`tx:${id}`));
  }

  // ── One-time sign-in links ────────────────────────

  /** A single-use nonce for a sign-in link; null once the hour's links are used up. */
  async issueLinkNonce(): Promise<{ nonce: string; exp: number } | null> {
    if (!(await this.rateLimit("links", LIMITS.maxLinksPerHour, 3_600_000)).ok) return null;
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

  // ── Expiring sealed records ───────────────────────

  private async putExpiring(key: string, value: unknown, ttlMs: number): Promise<void> {
    await this.sweep(key.startsWith("tx:") ? "tx:" : key);
    const rec: Expiring = { exp: this.now() + ttlMs, sealed: await this.sealer.seal(key, value) };
    await this.storage.put(key, rec);
  }

  /** `orExpired`: also a record that has expired but is still stored. */
  private async getExpiring<T>(key: string, orExpired = false): Promise<T | null> {
    const rec = await this.storage.get<Expiring>(key);
    if (!rec) return null;
    if (rec.exp <= this.now() && !orExpired) {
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

  /**
   * Deletes expired records under a prefix, so abandoned sign-ins don't pile
   * up. Listing reads every row, so at most every 10 minutes per prefix.
   */
  private async sweep(prefix: string): Promise<void> {
    const now = this.now();
    if (now - (this.lastSweep.get(prefix) ?? -Infinity) < LIMITS.sweepEveryMs) return;
    this.lastSweep.set(prefix, now);
    for (const [key, rec] of await this.storage.list<Partial<Counted>>({ prefix })) {
      // A count without times can still matter after its end (timesOf), for an hour at most
      const more = rec?.count !== undefined && !rec.times ? 3_600_000 : 0;
      if (typeof rec?.exp === "number" && rec.exp + more <= now) await this.storage.delete(key);
    }
  }
}
