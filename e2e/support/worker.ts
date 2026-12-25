/**
 * The Worker as it deploys, run locally: wrangler bundles src/index.ts
 * (`wrangler deploy --dry-run`, which uploads nothing), and Miniflare runs the
 * bundle with wrangler.jsonc's compatibility date and flags. Its outbound
 * fetch goes to a fake Wilma instead of the internet. Storage is in memory,
 * so each instance starts with no clients, no login and no rate limits.
 */
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { unstable_readConfig } from "wrangler";
import { sessionKeyV2 } from "../../src/vendor/wilmai/session-keys.js";
import { WILMA_HOST } from "./fake-wilma.js";

export const ROOT = resolve(import.meta.dirname, "../..");
export const BUNDLE_DIR = join(ROOT, ".wrangler", "e2e-bundle");

/** The owner PIN the tests type (digits, so the page shows a number pad) */
export const TEST_PIN = "2580";

export function bundleWorker(): void {
  execFileSync(
    process.execPath,
    [join(ROOT, "node_modules/wrangler/bin/wrangler.js"), "deploy", "--dry-run", "--outdir", BUNDLE_DIR],
    { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, WRANGLER_HIDE_BANNER: "true" } },
  );
}

/** Env["VAULT"], without the vault's own type, which needs the Workers types */
interface Vaults {
  idFromName(name: string): unknown;
  get(id: unknown): { loadSession(account: string): Promise<string | null> };
}

export interface LocalWorker {
  url: URL;
  /** The Wilma session the vault keeps for this username, as the client library saved it */
  savedSession(username: string): Promise<string | null>;
  dispose(): Promise<void>;
}

export async function startWorker(outbound: (request: Request) => Promise<Response>): Promise<LocalWorker> {
  const config = unstable_readConfig({ config: join(ROOT, "wrangler.jsonc") });
  // index.js first: workerd takes the first module as the main one
  const files = readdirSync(BUNDLE_DIR)
    .filter((f) => f.endsWith(".js") || f.endsWith(".yml") || (f.endsWith(".md") && f !== "README.md"))
    .sort((a, b) => Number(b === "index.js") - Number(a === "index.js"));
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      host: "127.0.0.1",
      port: 0,
      modulesRoot: BUNDLE_DIR,
      modules: files.map((f) => ({ type: f.endsWith(".js") ? "ESModule" : "Text", path: join(BUNDLE_DIR, f) })),
      compatibilityDate: config.compatibility_date,
      compatibilityFlags: config.compatibility_flags,
      durableObjects: Object.fromEntries(
        config.durable_objects.bindings.map((b) => [b.name, { className: b.class_name, useSQLite: true }]),
      ),
      kvNamespaces: config.kv_namespaces.map((k) => k.binding),
      bindings: {
        ...(config.vars as Record<string, string>),
        OWNER_PIN: TEST_PIN,
        // The fake Wilma answers from no Cloudflare data center
        WILMA_ALLOWED_COLOS: "",
      },
      outboundService: (request) => outbound(request as unknown as Request) as never,
    }),
  );
  const url = await mf.ready;
  const vaults = (await mf.getDurableObjectNamespace("VAULT")) as unknown as Vaults;
  return {
    url: new URL(url.href),
    savedSession: (username) => vaults.get(vaults.idFromName("owner")).loadSession(sessionKeyV2(`https://${WILMA_HOST}`, username)),
    dispose: () => mf.dispose(),
  };
}
