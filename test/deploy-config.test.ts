import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// What the Deploy to Cloudflare button reads: wrangler.jsonc for the
// resources, .dev.vars.example for the secrets it asks for, and package.json
// for the deploy command and the form's descriptions.

const wrangler = (() => {
  const parsed = ts.parseConfigFileTextToJson("wrangler.jsonc", readFileSync("wrangler.jsonc", "utf8"));
  if (parsed.error) throw new Error("wrangler.jsonc doesn't parse");
  return parsed.config;
})();
const pkg = JSON.parse(readFileSync("package.json", "utf8"));

describe(".dev.vars.example", () => {
  const lines = readFileSync(".dev.vars.example", "utf8").split("\n");
  const asked = lines.filter((l) => /^\s*[A-Z_]+\s*=/.test(l)).map((l) => l.split("=")[0].trim());

  it("makes the Deploy form ask for OWNER_PIN only", () => {
    // An empty WILMA_ALLOWED_COLOS secret would turn the Helsinki check off
    expect(asked).toEqual(["OWNER_PIN"]);
  });

  it("prefills no PIN", () => {
    expect(lines.find((l) => l.startsWith("OWNER_PIN="))).toBe("OWNER_PIN=");
  });

  it("keeps TOKEN_ENCRYPTION_KEY optional and commented out", () => {
    expect(lines).toContain("# TOKEN_ENCRYPTION_KEY=");
  });
});

describe("wrangler.jsonc", () => {
  it("lets Cloudflare provision the KV namespace on deploy", () => {
    expect(wrangler.kv_namespaces).toEqual([{ binding: "OAUTH_KV" }]);
  });

  it("creates the vault Durable Object", () => {
    expect(wrangler.durable_objects.bindings).toEqual([{ name: "VAULT", class_name: "WilmaVault" }]);
    expect(wrangler.migrations[0]).toEqual({ tag: "v1", new_sqlite_classes: ["WilmaVault"] });
  });

  it("runs in Finland and checks Wilma answers through Helsinki", () => {
    expect(wrangler.placement).toEqual({ mode: "targeted", region: "gcp:europe-north1" });
    expect(wrangler.vars.WILMA_ALLOWED_COLOS).toBe("HEL");
  });

  it("tells a tool call when the assistant gives it up", () => {
    expect(wrangler.compatibility_flags).toContain("enable_request_signal");
  });

  it("turns on the workers.dev address explicitly", () => {
    expect(wrangler.workers_dev).toBe(true);
  });
});

describe("package.json", () => {
  it("turns the Helsinki check off for local dev only", () => {
    expect(pkg.scripts.dev).toBe("wrangler dev --var WILMA_ALLOWED_COLOS:");
    expect(pkg.scripts.deploy).not.toContain("WILMA_ALLOWED_COLOS");
  });

  it("describes the Deploy form's fields", () => {
    const bindings = pkg.cloudflare.bindings;
    // Every field the form shows: the KV namespace, the secret and each var
    expect(Object.keys(bindings).sort()).toEqual(["OAUTH_KV", "OWNER_PIN", ...Object.keys(wrangler.vars)].sort());
    expect(bindings.OWNER_PIN.description).toContain("at least 4 characters");
    expect(bindings.WILMA_ALLOWED_COLOS.description).toContain("Leave as HEL");
  });
});
