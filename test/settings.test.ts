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

function setup(opts: { resurrect?: boolean; clientId?: string; redirectUri?: string } = {}) {
  const vault = new Vault(memoryStorage(), { pin: "4821", encryptionKey: KEY });
  const clientId = opts.clientId ?? "c1";
  let grants = [
    { id: "g1", clientId, userId: "owner", scope: [], metadata: {}, createdAt: 1_766_000_000, redirectUri: opts.redirectUri ?? "https://agent.meta.ai/api/hatch/oauth/callback" },
  ];
  // resurrect: a token refresh that raced the revoke writes the grant back
  const revokeGrant = vi.fn(async (id: string) => {
    if (!opts.resurrect) grants = grants.filter((g) => g.id !== id);
  });
  const env = {
    OWNER_PIN: "4821",
    TOKEN_ENCRYPTION_KEY: KEY,
    VAULT: { idFromName: (n: string) => n, get: () => vault },
    OAUTH_PROVIDER: {
      listUserGrants: async () => ({ items: grants }),
      lookupClient: async () => ({ clientId: "c1", clientName: "Muse <script>", redirectUris: ["https://agent.meta.ai/api/hatch/oauth/callback"] }),
      revokeGrant,
    },
  } as unknown as Env;
  return { env, vault, revokeGrant };
}

const noWait = { wait: async () => {} };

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
    expect(html).not.toContain("Assistants");
  });

  it("lists connected assistants after the PIN, asks, and disconnects one", async () => {
    const { env, revokeGrant } = setup();
    const { res, cookie } = await openSettings(env);
    expect(await res.text()).toContain("<small>Muse</small>");
    const ask = await handleSettings(new Request(`${ORIGIN}/settings?show=assistants&id=g1`, { headers: { Cookie: cookie } }), env, "test");
    expect(await ask.text()).toContain("Disconnect Muse?");
    expect(revokeGrant).not.toHaveBeenCalled();
    const after = await handleSettings(post({ action: "disconnect", grant: "g1" }, { Cookie: cookie }), env, "test", noWait);
    expect(revokeGrant).toHaveBeenCalledWith("g1", "owner");
    expect(await after.text()).toContain("Muse is disconnected");
  });

  it("refuses a disconnected app from then on, and doesn't list it when a refresh wrote its grant back", async () => {
    const { env, vault, revokeGrant } = setup({ resurrect: true });
    const { cookie } = await openSettings(env);
    const after = await handleSettings(post({ action: "disconnect", grant: "g1" }, { Cookie: cookie }), env, "test", noWait);
    expect(await vault.grantRevoked("g1")).toBe(true);
    expect(revokeGrant).toHaveBeenCalledWith("g1", "owner");
    // The grant is back in the library's store, but /mcp and /token refuse it: it's gone for the owner
    expect(await after.text()).toContain("Muse is disconnected");
    const list = await handleSettings(new Request(`${ORIGIN}/settings?show=assistants`, { headers: { Cookie: cookie } }), env, "test");
    expect(await list.text()).toContain("No assistant is connected");
  });

  it("answers once the app is refused and revoked, and revokes again after the answer", async () => {
    const { env, vault, revokeGrant } = setup();
    const { cookie } = await openSettings(env);
    let twoSecondsLater = () => {};
    const wait = () => new Promise<void>((resolve) => (twoSecondsLater = resolve));
    const work: Promise<unknown>[] = [];
    const deps = { wait, after: (p: Promise<unknown>) => void work.push(p) };
    const res = await handleSettings(post({ action: "disconnect", grant: "g1" }, { Cookie: cookie }), env, "test", deps);
    expect(await res.text()).toContain("Muse is disconnected");
    expect(await vault.grantRevoked("g1")).toBe(true);
    expect(revokeGrant).toHaveBeenCalledTimes(1);
    twoSecondsLater();
    await Promise.all(work);
    expect(work).toHaveLength(1);
    expect(revokeGrant.mock.calls).toEqual([["g1", "owner"], ["g1", "owner"]]);
  });

  it.each(["fails", "never runs"])("keeps a disconnected app refused and off the list when the second revoke %s", async (how) => {
    const { env, vault, revokeGrant } = setup({ resurrect: true });
    const { cookie } = await openSettings(env);
    const work: Promise<unknown>[] = [];
    const wait = async () => {
      if (how === "never runs") return new Promise<void>(() => {});
      revokeGrant.mockRejectedValueOnce(new Error("KV is down"));
    };
    const deps = { wait, after: (p: Promise<unknown>) => void work.push(p) };
    const res = await handleSettings(post({ action: "disconnect", grant: "g1" }, { Cookie: cookie }), env, "test", deps);
    expect(await res.text()).toContain("Muse is disconnected");
    if (how === "fails") await Promise.all(work); // and nothing is thrown after the answer
    expect(revokeGrant).toHaveBeenCalledTimes(how === "fails" ? 2 : 1);
    expect(await vault.grantRevoked("g1")).toBe(true);
    const list = await handleSettings(new Request(`${ORIGIN}/settings?show=assistants`, { headers: { Cookie: cookie } }), env, "test");
    expect(await list.text()).toContain("No assistant is connected");
  });

  it("never says an app is disconnected when it couldn't be refused or revoked", async () => {
    const { env, vault, revokeGrant } = setup();
    const { cookie } = await openSettings(env);
    const after = vi.fn();
    const disconnect = () => handleSettings(post({ action: "disconnect", grant: "g1" }, { Cookie: cookie }), env, "test", { ...noWait, after });
    vi.spyOn(vault, "markGrantRevoked").mockRejectedValueOnce(new Error("storage is down"));
    await expect(disconnect()).rejects.toThrow("storage is down");
    expect(revokeGrant).not.toHaveBeenCalled();
    revokeGrant.mockRejectedValueOnce(new Error("KV is down"));
    await expect(disconnect()).rejects.toThrow("KV is down");
    expect(after).not.toHaveBeenCalled();
  });

  it("closes Settings opened with the old PIN as soon as OWNER_PIN changes, before any PIN is entered", async () => {
    const { env, revokeGrant } = setup();
    const { cookie } = await openSettings(env);
    (env as { OWNER_PIN?: string }).OWNER_PIN = "7390";
    const res = await handleSettings(post({ action: "disconnect", grant: "g1" }, { Cookie: cookie }), env, "test", noWait);
    expect(revokeGrant).not.toHaveBeenCalled();
    expect(await res.text()).toContain('name="pin"');
  });

  it("names an assistant by where it goes back to, then its verified host, then its own word, escaped", async () => {
    const elsewhere = "https://chat.example/callback";
    const listed = async (opts: Parameters<typeof setup>[0]) => (await openSettings(setup(opts).env)).res.text();
    expect(await listed({ clientId: "https://muse.example/oauth/client.json" })).toContain("<small>Muse</small>");
    expect(await listed({ clientId: "https://muse.example/oauth/client.json", redirectUri: elsewhere })).toContain("<small>muse.example</small>");
    expect(await listed({ redirectUri: elsewhere })).toContain("<small>Muse &lt;script&gt;</small>");
  });

  it("closes every open Settings page on Close settings", async () => {
    const { env, revokeGrant } = setup();
    const first = await openSettings(env);
    const second = await openSettings(env);
    await handleSettings(post({ action: "lock" }, { Cookie: first.cookie }), env, "test");
    await handleSettings(post({ action: "disconnect", grant: "g1" }, { Cookie: second.cookie }), env, "test", noWait);
    expect(revokeGrant).not.toHaveBeenCalled();
  });

  it("refuses a post without Origin unless the browser says it's same-origin", async () => {
    const { env, revokeGrant } = setup();
    const { cookie } = await openSettings(env);
    const bare = (headers: Record<string, string>) =>
      new Request(`${ORIGIN}/settings`, {
        method: "POST",
        headers: { "CF-Connecting-IP": "203.0.113.9", Cookie: cookie, ...headers },
        body: new URLSearchParams({ action: "disconnect", grant: "g1" }),
      });
    expect((await handleSettings(bare({}), env, "test", noWait)).status).toBe(403);
    expect((await handleSettings(bare({ "Sec-Fetch-Site": "cross-site" }), env, "test", noWait)).status).toBe(403);
    expect(revokeGrant).not.toHaveBeenCalled();
    await handleSettings(bare({ "Sec-Fetch-Site": "same-origin" }), env, "test", noWait);
    expect(revokeGrant).toHaveBeenCalled();
  });

  it("answers a post that isn't a form with 400, not an error", async () => {
    const { env } = setup();
    const res = await handleSettings(
      new Request(`${ORIGIN}/settings`, { method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json" }, body: "{}" }),
      env,
      "test",
    );
    expect(res.status).toBe(400);
  });

  it("doesn't say the PIN is digits", async () => {
    const { env } = setup();
    const html = await (await handleSettings(new Request(`${ORIGIN}/settings`), env, "test")).text();
    expect(html).not.toContain("inputmode=");
  });

  it("refuses changes without the settings cookie or from another site", async () => {
    const { env, revokeGrant } = setup();
    const { cookie } = await openSettings(env);
    await handleSettings(post({ action: "disconnect", grant: "g1" }), env, "test");
    await handleSettings(post({ action: "disconnect", grant: "g1" }, { Cookie: cookie, Origin: "https://evil.example" }), env, "test");
    expect(revokeGrant).not.toHaveBeenCalled();
  });

  it("asks before it forgets the login", async () => {
    const { env, vault } = setup();
    await vault.saveLogin({ baseUrl: "https://helsinki.inschool.fi", username: "parent", password: "pw" }, "{}", false);
    const { cookie } = await openSettings(env);
    const page = (show: string) => handleSettings(new Request(`${ORIGIN}/settings?show=${show}`, { headers: { Cookie: cookie } }), env, "test");
    expect(await (await page("login")).text()).not.toContain('value="forget"');
    expect(await (await page("delete")).text()).toContain('value="forget"');
    expect(await vault.loadLogin()).not.toBeNull();
    await handleSettings(post({ action: "forget" }, { Cookie: cookie }), env, "test");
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
