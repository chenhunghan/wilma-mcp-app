import { describe, expect, it } from "vitest";
import { LIMITS, Vault, type VaultStorage } from "../src/vault.js";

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

const PASS = "correct horse battery";

const KEY = "a".repeat(64);
const login = { baseUrl: "https://example.inschool.fi", username: "parent@example.com", password: "hunter2" };

describe("Vault", () => {
  it("keeps the login and session sealed, and shows no secrets in loginInfo", async () => {
    const storage = memoryStorage();
    const vault = new Vault(storage, { passphrase: "pass", encryptionKey: KEY });
    await vault.saveLogin({ ...login, totpSecret: "GEZDGNBVGY3TQOJQ" }, '{"cookies":[]}', true);
    for (const value of storage.raw.values()) {
      expect(JSON.stringify(value)).not.toContain("hunter2");
      expect(JSON.stringify(value)).not.toContain("GEZDGNBV");
    }
    expect((await vault.loadLogin())?.password).toBe("hunter2");
    expect(await vault.loadSession()).toBe('{"cookies":[]}');
    const info = await vault.loginInfo();
    expect(info).toMatchObject({ baseUrl: login.baseUrl, username: login.username, twoStep: "key" });
    expect(JSON.stringify(info)).not.toContain("hunter2");
  });

  it("bumps the login version on save and clear, and clear drops the session", async () => {
    const vault = new Vault(memoryStorage(), { encryptionKey: KEY });
    const v0 = await vault.loginVersion();
    await vault.saveLogin(login, "s", false);
    expect(await vault.loginVersion()).toBe(v0 + 1);
    expect((await vault.loginInfo())?.twoStep).toBe("none");
    await vault.clearLogin();
    expect(await vault.loginVersion()).toBe(v0 + 2);
    expect(await vault.loadLogin()).toBeNull();
    expect(await vault.loadSession()).toBeNull();
  });

  it("keeps a login sealed under another key, so the old key recovers it", async () => {
    const storage = memoryStorage();
    await new Vault(storage, { encryptionKey: KEY }).saveLogin(login, "s", false);
    const other = new Vault(storage, { encryptionKey: "b".repeat(64) });
    expect(await other.loadLogin()).toBeNull();
    expect(await other.loginUnreadable()).toBe(true);
    expect((await new Vault(storage, { encryptionKey: KEY }).loadLogin())?.password).toBe("hunter2");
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

  it("locks out a client after 5 wrong passphrases, not the owner elsewhere", async () => {
    const vault = new Vault(memoryStorage(), { passphrase: PASS, encryptionKey: KEY });
    for (let i = 0; i < 4; i++) expect(await vault.checkPassphrase("wrong", "ip1")).toEqual({ ok: false, reason: "wrong" });
    const fifth = await vault.checkPassphrase("wrong", "ip1");
    expect(fifth).toMatchObject({ ok: false, reason: "locked", retryAfterMs: expect.any(Number) });
    expect((await vault.checkPassphrase(PASS, "ip1")).ok).toBe(false);
    expect((await vault.checkPassphrase(PASS, "ip2")).ok).toBe(true);
  });

  it("refuses every passphrase after 50 wrong ones a day from many addresses", async () => {
    let now = 1_000_000;
    const vault = new Vault(memoryStorage(), { passphrase: PASS, encryptionKey: KEY }, () => now);
    for (let n = 0; n < 500; n++) {
      for (let g = 0; g < 4; g++) await vault.checkPassphrase(`wrong${g}`, `client${n}`);
    }
    expect(await vault.checkPassphrase(PASS, "owner")).toMatchObject({ ok: false, reason: "locked-for-all" });
    now += LIMITS.dayMs;
    expect((await vault.checkPassphrase(PASS, "owner")).ok).toBe(true);
  });

  it("refuses every passphrase when none is set or it's too short", async () => {
    expect(await new Vault(memoryStorage(), { encryptionKey: KEY }).checkPassphrase("", "ip")).toMatchObject({ reason: "unset" });
    const short = new Vault(memoryStorage(), { passphrase: "short", encryptionKey: KEY });
    expect(await short.checkPassphrase("short", "ip")).toMatchObject({ ok: false, reason: "unset" });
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

  it("uses a sign-in link nonce once", async () => {
    const vault = new Vault(memoryStorage(), { encryptionKey: KEY });
    const { nonce } = (await vault.issueLinkNonce())!;
    expect(await vault.peekLinkNonce(nonce)).toBe(true);
    expect(await vault.consumeLinkNonce(nonce)).toBe(true);
    expect(await vault.consumeLinkNonce(nonce)).toBe(false);
  });
});
