import { describe, expect, it } from "vitest";
import { trustedRedirect } from "../src/assistants.js";
import { Sealer } from "../src/crypto.js";
import { grantOf, refreshTokenOf } from "../src/grants.js";
import { checkSignInLink, createSignInLink } from "../src/signin-link.js";
import { Vault, type VaultStorage } from "../src/vault.js";

const KEY = "d".repeat(64);

function memoryStorage(): VaultStorage {
  const raw = new Map<string, unknown>();
  return {
    get: async <T>(key: string) => raw.get(key) as T | undefined,
    put: async <T>(key: string, value: T) => void raw.set(key, value),
    delete: async (key: string) => raw.delete(key),
    list: async <T>({ prefix }: { prefix: string }) => new Map([...raw].filter(([k]) => k.startsWith(prefix))) as Map<string, T>,
  };
}

describe("signed values", () => {
  it("a sign-in link opens only with its own kind of token", async () => {
    const vault = new Vault(memoryStorage(), { encryptionKey: KEY });
    const sealer = new Sealer(KEY);
    const link = (await createSignInLink(vault, sealer, "https://w.example"))!;
    const token = decodeURIComponent(new URL(link).searchParams.get("t")!);
    expect(await checkSignInLink(vault, sealer, token)).toMatchObject({ person: "owner" });
    const { nonce } = (await vault.issueLinkNonce())!;
    // Same key, same fields, but not marked as a link (e.g. another signed value)
    const untyped = await sealer.sign(JSON.stringify({ n: nonce, exp: Date.now() + 60_000, p: "owner" }));
    expect(await checkSignInLink(vault, sealer, untyped)).toBeNull();
  });
});

describe("OAuth error redirects", () => {
  it("go only to the exact callbacks the page calls known, and to loopback addresses", () => {
    expect(trustedRedirect("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(trustedRedirect("https://claude.ai/api/mcp/auth_callback?to=x")).toBe(false);
    expect(trustedRedirect("https://claude.ai/api/mcp/auth_callback/")).toBe(false);
    expect(trustedRedirect("https://claude.ai/somewhere-else")).toBe(false);
    expect(trustedRedirect("https://evil.example/phish")).toBe(false);
    for (const local of ["http://localhost:33418/callback", "https://localhost/cb", "http://127.0.0.1:9/cb?a=b", "http://127.8.0.2/cb", "http://[::1]:9/cb"]) {
      expect(trustedRedirect(local), local).toBe(true);
    }
    for (const other of ["http://localhost.evil.example/cb", "http://127.0.0.1.evil.example/cb", "http://localhost@evil.example/cb", "http://128.0.0.1/cb", "app://localhost/cb", "not a url", ""]) {
      expect(trustedRedirect(other), other).toBe(false);
    }
  });
});

describe("grant ids in tokens", () => {
  it("reads the grant from user:grant:secret", () => {
    expect(grantOf("owner:abc-123:secret")).toBe("abc-123");
    expect(grantOf("opaque")).toBeNull();
    expect(grantOf(undefined)).toBeNull();
  });

  it("finds the refresh token of a refresh request and leaves the body for the library", async () => {
    const request = new Request("https://w.example/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "grant_type=refresh_token&refresh_token=owner%3Ag1%3As",
    });
    expect(grantOf(await refreshTokenOf(request))).toBe("g1");
    expect(await request.text()).toContain("refresh_token=");
  });

  it("reads the content type as the OAuth library does: any case, with parameters", async () => {
    for (const type of ["Application/X-WWW-Form-Urlencoded", "APPLICATION/X-WWW-FORM-URLENCODED; charset=utf-8"]) {
      const request = new Request("https://w.example/token", {
        method: "POST",
        headers: { "Content-Type": type },
        body: "grant_type=refresh_token&refresh_token=owner%3Ag2%3As",
      });
      expect(grantOf(await refreshTokenOf(request))).toBe("g2");
    }
  });
});
