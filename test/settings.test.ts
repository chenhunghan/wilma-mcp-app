import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env.js";
import { handleSettings } from "../src/settings.js";
import { Vault, type VaultStorage } from "../src/vault.js";

const KEY = "c".repeat(64);
const ORIGIN = "https://wilma.example.workers.dev";

function memoryStorage(): VaultStorage {
  const raw = new Map<string, unknown>();
  return {
    get: async <T>(key: string) => raw.get(key) as T | undefined,
    put: async <T>(key: string, value: T) => void raw.set(key, value),
    delete: async (key: string) => raw.delete(key),
    list: async <T>({ prefix }: { prefix: string }) =>
      new Map([...raw].filter(([k]) => k.startsWith(prefix))) as Map<string, T>,
  };
}

function setup() {
  const vault = new Vault(memoryStorage(), { pin: "4821", encryptionKey: KEY });
  const revokeGrant = vi.fn(async () => {});
  const env = {
    OWNER_PIN: "4821",
    TOKEN_ENCRYPTION_KEY: KEY,
    VAULT: { idFromName: (n: string) => n, get: () => vault },
    OAUTH_PROVIDER: {
      listUserGrants: async () => ({
        items: [
          { id: "g1", clientId: "c1", userId: "owner", scope: [], metadata: {}, createdAt: 1_766_000_000, redirectUri: "https://agent.meta.ai/api/hatch/oauth/callback" },
        ],
      }),
      lookupClient: async () => ({ clientId: "c1", clientName: "Muse <script>", redirectUris: ["https://agent.meta.ai/api/hatch/oauth/callback"] }),
      revokeGrant,
    },
  } as unknown as Env;
  return { env, vault, revokeGrant };
}

const post = (fields: Record<string, string>, headers: Record<string, string> = {}) =>
  new Request(`${ORIGIN}/settings`, {
    method: "POST",
    headers: { Origin: ORIGIN, "CF-Connecting-IP": "203.0.113.9", ...headers },
    body: new URLSearchParams(fields),
  });

async function openSettings(env: Env) {
  const res = await handleSettings(post({ action: "pin", pin: "4821" }), env, "test");
  const cookie = res.headers.get("Set-Cookie")!.split(";")[0];
  return { res, cookie };
}

describe("Settings page", () => {
  it("asks for the PIN first and shows nothing else", async () => {
    const { env } = setup();
    const res = await handleSettings(new Request(`${ORIGIN}/settings`), env, "test");
    // With no-referrer, browsers post `Origin: null` and the Origin check would refuse the owner
    expect(res.headers.get("Referrer-Policy")).toBe("same-origin");
    const html = await res.text();
    expect(html).toContain('name="pin"');
    expect(html).not.toContain("Connected apps");
  });

  it("lists connected apps after the PIN, escaped, and disconnects one", async () => {
    const { env, revokeGrant } = setup();
    const { res, cookie } = await openSettings(env);
    const html = await res.text();
    expect(html).toContain("Muse &lt;script&gt;");
    expect(html).toContain("agent.meta.ai");
    const after = await handleSettings(post({ action: "disconnect", grant: "g1" }, { Cookie: cookie }), env, "test");
    expect(revokeGrant).toHaveBeenCalledWith("g1", "owner");
    expect(await after.text()).toContain("Disconnected");
  });

  it("refuses changes without the settings cookie or from another site", async () => {
    const { env, revokeGrant } = setup();
    const { cookie } = await openSettings(env);
    await handleSettings(post({ action: "disconnect", grant: "g1" }), env, "test");
    await handleSettings(post({ action: "disconnect", grant: "g1" }, { Cookie: cookie, Origin: "https://evil.example" }), env, "test");
    expect(revokeGrant).not.toHaveBeenCalled();
  });

  it("forgets the login only when confirmed", async () => {
    const { env, vault } = setup();
    await vault.saveLogin({ baseUrl: "https://helsinki.inschool.fi", username: "parent", password: "pw" }, "{}", false);
    const { cookie } = await openSettings(env);
    await handleSettings(post({ action: "forget" }, { Cookie: cookie }), env, "test");
    expect(await vault.loadLogin()).not.toBeNull();
    await handleSettings(post({ action: "forget", confirm: "yes" }, { Cookie: cookie }), env, "test");
    expect(await vault.loadLogin()).toBeNull();
  });

  it("does not open for a sign-in link token in the cookie", async () => {
    const { env, revokeGrant } = setup();
    const { Sealer } = await import("../src/crypto.js");
    const linkToken = await new Sealer(KEY).sign(JSON.stringify({ n: "nonce", exp: Date.now() + 60_000, p: "owner" }));
    await handleSettings(post({ action: "disconnect", grant: "g1" }, { Cookie: `__Host-wmsettings=${linkToken}` }), env, "test");
    expect(revokeGrant).not.toHaveBeenCalled();
  });
});
