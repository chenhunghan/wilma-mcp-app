import { describe, expect, it } from "vitest";
import { encryptionKey, type Env } from "../src/env.js";
import { LIMITS, Vault, type VaultStorage } from "../src/vault.js";
import { sessionKeyV2 } from "../src/vendor/wilmai/session-keys.js";

function memoryStorage(): VaultStorage & { raw: Map<string, unknown>; rowsListed: number } {
  const raw = new Map<string, unknown>();
  const storage = {
    raw,
    rowsListed: 0,
    get: async <T>(key: string) => raw.get(key) as T | undefined,
    put: async <T>(key: string, value: T) => void raw.set(key, value),
    delete: async (key: string) => raw.delete(key),
    list: async <T>({ prefix }: { prefix: string }) => {
      const rows = [...raw].filter(([k]) => k.startsWith(prefix));
      storage.rowsListed += rows.length;
      return new Map(rows) as Map<string, T>;
    },
  };
  return storage;
}

const PASS = "4821";

const KEY = "a".repeat(64);
const login = { baseUrl: "https://example.inschool.fi", username: "parent@example.com", password: "hunter2" };

describe("Vault", () => {
  it("keeps the login and session sealed, and shows no secrets in loginInfo", async () => {
    const storage = memoryStorage();
    const vault = new Vault(storage, { pin: "pass", encryptionKey: KEY });
    await vault.saveLogin({ ...login, totpSecret: "GEZDGNBVGY3TQOJQ" }, '{"cookies":[]}', true);
    for (const value of storage.raw.values()) {
      expect(JSON.stringify(value)).not.toContain("hunter2");
      expect(JSON.stringify(value)).not.toContain("GEZDGNBV");
    }
    expect((await vault.loadLogin())?.password).toBe("hunter2");
    expect(await vault.loadSession(sessionKeyV2(login.baseUrl, login.username))).toBe('{"cookies":[]}');
    const info = await vault.loginInfo();
    expect(info).toMatchObject({ baseUrl: login.baseUrl, username: login.username, twoStep: "key" });
    expect(JSON.stringify(info)).not.toContain("hunter2");
  });

  it("bumps the login version on save and clear, and clear drops the session", async () => {
    const storage = memoryStorage();
    const vault = new Vault(storage, { encryptionKey: KEY });
    const v0 = await vault.loginVersion();
    await vault.saveLogin(login, "s", false);
    expect(await vault.loginVersion()).toBe(v0 + 1);
    expect((await vault.loginInfo())?.twoStep).toBe("none");
    await vault.clearLogin();
    expect(await vault.loginVersion()).toBe(v0 + 2);
    expect(await vault.loadLogin()).toBeNull();
    expect(storage.raw.has("session")).toBe(false);
  });

  it("keeps a login sealed under another key, so the old key recovers it", async () => {
    const storage = memoryStorage();
    await new Vault(storage, { encryptionKey: KEY }).saveLogin(login, "s", false);
    const other = new Vault(storage, { encryptionKey: "b".repeat(64) });
    expect(await other.loadLogin()).toBeNull();
    expect(await other.loginUnreadable()).toBe(true);
    expect((await new Vault(storage, { encryptionKey: KEY }).loadLogin())?.password).toBe("hunter2");
  });

  it("asks for the encryption key again after a failed load, and once for calls made together", async () => {
    let loads = 0;
    const encryptionKey = async () => {
      if (++loads === 1) throw new Error("the key's own object restarted");
      return KEY;
    };
    const vault = new Vault(memoryStorage(), { pin: PASS, encryptionKey });
    const together = () => Promise.allSettled([vault.checkPin(PASS, "me"), vault.putSignIn("t", { kind: "authorize", browser: "b", stage: "pin" })]);
    expect((await together()).map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(loads).toBe(1);
    expect((await together()).map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(loads).toBe(2);
  });

  it("gets the generated key for one request when the request that asked first has ended", async () => {
    let asked = 0;
    const keyring = { generatedKey: () => (++asked === 1 ? new Promise<string>(() => undefined) : Promise.resolve(KEY)) };
    const env = { VAULT: { idFromName: (n: string) => n, get: () => keyring } } as unknown as Env;
    // Its browser went away while the key loaded: on Cloudflare this never settles
    void encryptionKey(env);
    const soon = new Promise((resolve) => setTimeout(resolve, 50, "never came"));
    expect(await Promise.race([encryptionKey(env), soon])).toBe(KEY);
    expect(await encryptionKey(env)).toBe(KEY);
    expect(asked, "then it's kept").toBe(2);
  });

  it("pauses tool logins for the login whose code got an unclear answer, not for a newer one", async () => {
    let now = 1_000_000;
    const vault = new Vault(memoryStorage(), { encryptionKey: KEY }, () => now);
    await vault.pauseToolLogins(1, LIMITS.loginPauseMs);
    // A shorter one doesn't end it
    await vault.pauseToolLogins(1, LIMITS.toolLoginMs);
    now += 60_000;
    expect(await vault.claimToolLogin(1)).toEqual({ ok: false, reason: "login-paused", retryAfterMs: LIMITS.loginPauseMs - 60_000 });
    expect(await vault.claimToolLogin(2)).toEqual({ ok: true });
    now += LIMITS.toolLoginMs;
    await vault.pauseToolLogins(2, LIMITS.loginPauseMs);
    // The old login's answer comes late
    await vault.pauseToolLogins(1, LIMITS.loginPauseMs);
    expect(await vault.claimToolLogin(2)).toMatchObject({ reason: "login-paused" });
  });

  it("ends the pause when its time is over", async () => {
    let now = 1_000_000;
    const vault = new Vault(memoryStorage(), { encryptionKey: KEY }, () => now);
    await vault.pauseToolLogins(1, LIMITS.loginPauseMs);
    now += 60_000;
    expect(await vault.claimToolLogin(1)).toMatchObject({ ok: false });
    now += LIMITS.loginPauseMs - 60_000;
    expect(await vault.claimToolLogin(1)).toEqual({ ok: true });
  });

  it("remembers a rejected login until a new one is saved", async () => {
    const vault = new Vault(memoryStorage(), { encryptionKey: KEY });
    await vault.saveLogin(login, "s", false);
    const v = await vault.loginVersion();
    await vault.markLoginRejected(v);
    expect(await vault.loginRejected(v)).toBe(true);
    await vault.saveLogin({ ...login, password: "new" }, "s", false);
    expect(await vault.loginRejected(await vault.loginVersion())).toBe(false);
  });

  it("locks out a client after 5 wrong PINs, not the owner elsewhere", async () => {
    const vault = new Vault(memoryStorage(), { pin: PASS, encryptionKey: KEY });
    for (let i = 0; i < 4; i++) expect(await vault.checkPin("wrong", "ip1")).toEqual({ ok: false, reason: "wrong" });
    const fifth = await vault.checkPin("wrong", "ip1");
    expect(fifth).toMatchObject({ ok: false, reason: "locked", retryAfterMs: expect.any(Number) });
    expect((await vault.checkPin(PASS, "ip1")).ok).toBe(false);
    expect((await vault.checkPin(PASS, "ip2")).ok).toBe(true);
  });

  it("refuses every PIN after 50 wrong ones a day from many addresses", async () => {
    let now = 1_000_000;
    const vault = new Vault(memoryStorage(), { pin: PASS, encryptionKey: KEY }, () => now);
    for (let n = 0; n < 500; n++) {
      for (let g = 0; g < 4; g++) await vault.checkPin(`wrong${g}`, `client${n}`);
    }
    expect(await vault.checkPin(PASS, "owner")).toMatchObject({ ok: false, reason: "locked-for-all" });
    now += LIMITS.dayMs;
    expect((await vault.checkPin(PASS, "owner")).ok).toBe(true);
  });

  it("refuses every PIN when none is set or it's too short", async () => {
    expect(await new Vault(memoryStorage(), { encryptionKey: KEY }).checkPin("", "ip")).toMatchObject({ reason: "unset" });
    const short = new Vault(memoryStorage(), { pin: "abc", encryptionKey: KEY });
    expect(await short.checkPin("abc", "ip")).toMatchObject({ ok: false, reason: "unset" });
  });

  it("caps Wilma logins per sign-in even when requests arrive together", async () => {
    const vault = new Vault(memoryStorage(), { encryptionKey: KEY });
    const results = await Promise.all(Array.from({ length: 40 }, () => vault.reserveWilmaLogin("tx1")));
    expect(results.filter((r) => r.ok)).toHaveLength(LIMITS.maxAttempts);
    expect(results.find((r) => !r.ok)).toMatchObject({ scope: "signin" });
  });

  it("caps Wilma logins per link across sign-ins, and for the whole server", async () => {
    const vault = new Vault(memoryStorage(), { encryptionKey: KEY });
    for (let i = 0; i < LIMITS.maxAttempts; i++) expect((await vault.reserveWilmaLogin(`a${i}`, "link1")).ok).toBe(true);
    expect(await vault.reserveWilmaLogin("a-next", "link1")).toMatchObject({ ok: false, scope: "signin" });
    for (let i = 0; i < LIMITS.maxLoginsPerWindow - LIMITS.maxAttempts; i++) {
      expect((await vault.reserveWilmaLogin(`b${i}`)).ok).toBe(true);
    }
    expect(await vault.reserveWilmaLogin("c")).toMatchObject({ ok: false, scope: "server" });
  });

  it.each([
    ["10 for the server", LIMITS.maxLoginsPerWindow, (v: Vault, n: number) => v.reserveWilmaLogin(`t${n}`)],
    ["5 for a sign-in", LIMITS.maxAttempts, (v: Vault) => v.reserveWilmaLogin("t")],
    ["20 of anything else", 20, (v: Vault) => v.rateLimit("messages", 20, LIMITS.loginWindowMs)],
  ])("holds the limit over any 15 minutes, not only from the first: %s", async (_, limit, event) => {
    let now = 1_000_000;
    const vault = new Vault(memoryStorage(), { encryptionKey: KEY }, () => now);
    let made = 0;
    const next = () => event(vault, made++);
    expect((await next()).ok).toBe(true);
    now += LIMITS.loginWindowMs - 1_000;
    for (let i = 1; i < limit; i++) expect((await next()).ok).toBe(true);
    expect(await next()).toMatchObject({ ok: false, retryAfterMs: 1_000 });
    // The first one is 15 minutes old: room for one more, not for all
    now += 1_000;
    expect((await next()).ok).toBe(true);
    expect(await next()).toMatchObject({ ok: false, retryAfterMs: LIMITS.loginWindowMs - 1_000 });
  });

  it.each([
    ["before", -60_000],
    ["after", 60_000],
  ])("holds the limit across the update from a version that kept only the number of logins: %s its count ended", async (_, updated) => {
    const ended = 10_000_000;
    let now = ended + updated;
    const storage = memoryStorage();
    storage.raw.set("rate:login:all", { count: 9, exp: ended });
    const vault = new Vault(storage, { encryptionKey: KEY }, () => now);
    // Opening the page sweeps
    await vault.rateLimit("start:me", 20, LIMITS.signInMs);
    // The 9 may all have been in the last second before the update, or before their count ended
    const last = Math.min(ended, now);
    expect((await vault.reserveWilmaLogin("a")).ok).toBe(true);
    expect(await vault.reserveWilmaLogin("b")).toMatchObject({ ok: false, retryAfterMs: last + LIMITS.loginWindowMs - now });
    now = last + LIMITS.loginWindowMs - 1;
    expect(await vault.reserveWilmaLogin("b")).toMatchObject({ ok: false, retryAfterMs: 1 });
    now += 1;
    expect((await vault.reserveWilmaLogin("b")).ok).toBe(true);
  });

  it("says once how long to wait after that update, also when nothing has room", async () => {
    let now = 10_000_000;
    const storage = memoryStorage();
    storage.raw.set("rate:login:all", { count: 10, exp: now + 60_000 });
    const vault = new Vault(storage, { encryptionKey: KEY }, () => now);
    expect(await vault.reserveWilmaLogin("a")).toMatchObject({ ok: false, retryAfterMs: LIMITS.loginWindowMs });
    now += 5 * 60_000;
    expect(await vault.reserveWilmaLogin("a")).toMatchObject({ ok: false, retryAfterMs: LIMITS.loginWindowMs - 5 * 60_000 });
  });

  it("keeps a link's 5 logins used for as long as the link lives", async () => {
    let now = 1_000_000;
    const vault = new Vault(memoryStorage(), { encryptionKey: KEY }, () => now);
    const { nonce } = (await vault.issueLinkNonce())!;
    for (let i = 0; i < LIMITS.maxAttempts; i++) expect((await vault.reserveWilmaLogin(`a${i}`, nonce)).ok).toBe(true);
    now += LIMITS.signInMs - 1;
    expect(await vault.peekLinkNonce(nonce)).toBe(true);
    expect(await vault.reserveWilmaLogin("late", nonce)).toMatchObject({ ok: false, scope: "signin" });
    now += 1;
    expect(await vault.peekLinkNonce(nonce)).toBe(false);
  });

  it("saves a step only from the stage and school it was loaded at, and renews the sign-in each time", async () => {
    let now = 1_000_000;
    const vault = new Vault(memoryStorage(), { encryptionKey: KEY }, () => now);
    const school = (name: string) => ({ url: `https://${name}.inschool.fi`, name });
    const tx = { kind: "authorize", browser: "b", stage: "wilma", school: school("espoo") } as const;
    await vault.putSignIn("t", tx);
    now += LIMITS.signInMs - 1;
    expect(await vault.updateSignIn("t", { ...tx, stage: "mfa", password: "other" }, { ...tx, school: school("helsinki") })).toBe(false);
    const steps = ["first", "second"].map((password) => vault.updateSignIn("t", { ...tx, stage: "mfa", password }, tx));
    expect(await Promise.all(steps)).toEqual([true, false]);
    now += LIMITS.signInMs - 1;
    expect(await vault.getSignIn("t")).toMatchObject({ stage: "mfa", password: "first" });
    // Accepted (spec/README.md): a step that took past the end still renews it
    now += 2;
    expect(await vault.updateSignIn("t", { ...tx, stage: "mfa" }, { ...tx, stage: "mfa" })).toBe(true);
    expect(await vault.getSignIn("t")).toMatchObject({ stage: "mfa" });
  });

  it("limits sign-in links per hour", async () => {
    const vault = new Vault(memoryStorage(), { encryptionKey: KEY });
    for (let i = 0; i < LIMITS.maxLinksPerHour; i++) expect(await vault.issueLinkNonce()).not.toBeNull();
    expect(await vault.issueLinkNonce()).toBeNull();
  });

  it("sweeps expired rows at most every 10 minutes, not on every request", async () => {
    let now = 1_000_000;
    const storage = memoryStorage();
    const vault = new Vault(storage, { encryptionKey: KEY }, () => now);
    for (let n = 0; n < 1000; n++) await vault.rateLimit(`start:${n}`, 20, 60_000);
    expect(storage.rowsListed).toBeLessThan(10);
    now += LIMITS.sweepEveryMs;
    await vault.rateLimit("start:late", 20, 60_000);
    expect([...storage.raw.keys()].filter((k) => k.startsWith("rate:start:"))).toEqual(["rate:start:late"]);
  });

  it("uses a sign-in link once, and not after its 15 minutes", async () => {
    let now = 1_000_000;
    const vault = new Vault(memoryStorage(), { encryptionKey: KEY }, () => now);
    const save = async (nonce: string) => {
      await vault.putSignIn("tx", { kind: "signin", browser: "b", stage: "wilma", linkNonce: nonce });
      return vault.saveLoginFor("tx", login, "{}", false, nonce);
    };
    const { nonce } = (await vault.issueLinkNonce())!;
    expect(await vault.peekLinkNonce(nonce)).toBe(true);
    expect(await save(nonce)).toBe(true);
    expect(await save(nonce)).toBe(false);
    const late = (await vault.issueLinkNonce())!;
    now += LIMITS.signInMs;
    expect(await save(late.nonce)).toBe(false);
  });

  it("starts the PIN counters over when OWNER_PIN changes, and closes Settings", async () => {
    const storage = memoryStorage();
    const old = new Vault(storage, { pin: PASS, encryptionKey: KEY });
    for (let n = 0; n < 20; n++) for (let g = 0; g < 4; g++) await old.checkPin(`wrong${g}`, `client${n}`);
    expect(await old.checkPin(PASS, "owner")).toMatchObject({ reason: "locked-for-all" });
    const epoch = await old.settingsEpoch();

    // The owner sets a new PIN in Cloudflare; the Durable Object starts with it
    const renewed = new Vault(storage, { pin: "7390", encryptionKey: KEY });
    expect((await renewed.checkPin("7390", "owner")).ok).toBe(true);
    expect(await renewed.settingsEpoch()).toBe(epoch + 1);
    expect([...storage.raw.keys()].filter((k) => k.startsWith("pin:"))).toEqual([]);
    // Same PIN again: nothing resets
    await renewed.checkPin("wrong", "x");
    expect((await renewed.checkPin("7390", "owner")).ok).toBe(true);
    expect(await renewed.settingsEpoch()).toBe(epoch + 1);
    // The fingerprint isn't the PIN or a plain hash of it
    expect(JSON.stringify([...storage.raw])).not.toContain("7390");
  });

  it("forgets the login with sign-ins in progress and unused links", async () => {
    const storage = memoryStorage();
    const vault = new Vault(storage, { pin: PASS, encryptionKey: KEY });
    await vault.saveLogin(login, "{}", false);
    await vault.markLoginRejected(await vault.loginVersion());
    await vault.putSignIn("tx1234567890", { kind: "signin", browser: "b", stage: "mfa", password: "hunter2" });
    const { nonce } = (await vault.issueLinkNonce())!;
    await vault.forgetLogin();
    expect(await vault.loadLogin()).toBeNull();
    expect(await vault.getSignIn("tx1234567890")).toBeNull();
    expect(await vault.peekLinkNonce(nonce)).toBe(false);
    expect(storage.raw.has("login-rejected")).toBe(false);
  });

  it("remembers disconnected grants for longer than a grant can live", async () => {
    let now = 1_000_000;
    const vault = new Vault(memoryStorage(), { encryptionKey: KEY }, () => now);
    await vault.markGrantRevoked("g1");
    expect(await vault.grantRevoked("g1")).toBe(true);
    expect(await vault.grantRevoked("g2")).toBe(false);
    now += 60 * 86_400_000;
    expect(await vault.grantRevoked("g1")).toBe(true);
  });
});
