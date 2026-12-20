import { describe, expect, it } from "vitest";
import { Vault, type VaultStorage } from "../src/vault.js";

function memoryStorage(): VaultStorage & { raw: Map<string, unknown> } {
  const raw = new Map<string, unknown>();
  return {
    raw,
    get: async <T>(key: string) => raw.get(key) as T | undefined,
    put: async (key, value) => void raw.set(key, value),
    delete: async (key) => raw.delete(key),
    list: async <T>({ prefix }: { prefix: string }) =>
      new Map([...raw].filter(([k]) => k.startsWith(prefix))) as Map<string, T>,
  };
}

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

  it("drops a login sealed under another key instead of failing", async () => {
    const storage = memoryStorage();
    await new Vault(storage, { encryptionKey: KEY }).saveLogin(login, "s", false);
    const other = new Vault(storage, { encryptionKey: "b".repeat(64) });
    expect(await other.loadLogin()).toBeNull();
  });

  it("locks out a client after 5 wrong passphrases, not the owner elsewhere", async () => {
    const vault = new Vault(memoryStorage(), { passphrase: "right", encryptionKey: KEY });
    for (let i = 0; i < 4; i++) expect((await vault.checkPassphrase("wrong", "ip1")).ok).toBe(false);
    const fifth = await vault.checkPassphrase("wrong", "ip1");
    expect(fifth).toMatchObject({ ok: false, retryAfterMs: expect.any(Number) });
    expect((await vault.checkPassphrase("right", "ip1")).ok).toBe(false);
    expect((await vault.checkPassphrase("right", "ip2")).ok).toBe(true);
  });

  it("refuses every passphrase when none is set", async () => {
    const vault = new Vault(memoryStorage(), { encryptionKey: KEY });
    expect((await vault.checkPassphrase("", "ip")).ok).toBe(false);
  });

  it("uses a sign-in link nonce once", async () => {
    const vault = new Vault(memoryStorage(), { encryptionKey: KEY });
    const { nonce } = await vault.issueLinkNonce();
    expect(await vault.peekLinkNonce(nonce)).toBe(true);
    expect(await vault.consumeLinkNonce(nonce)).toBe(true);
    expect(await vault.consumeLinkNonce(nonce)).toBe(false);
  });
});
