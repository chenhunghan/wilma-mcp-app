import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { expect, it, vi } from "vitest";
import pkg from "../../package.json" with { type: "json" };

// Several processes each, and npm: seconds on a busy computer
vi.setConfig({ testTimeout: 30_000 });

/** Every file of this project, and every package, that an entry point needs. */
async function needs(entry: string): Promise<string[]> {
  const options = { bundle: true, write: false, metafile: true, packages: "external", platform: "neutral", loader: { ".md": "text", ".yml": "text" } } as const;
  const { metafile } = await build({ entryPoints: [entry], external: ["cloudflare:workers"], ...options });
  return Object.entries(metafile.inputs).flatMap(([file, { imports }]) => [file, ...imports.filter((i) => i.external).map((i) => i.path)]);
}

it("the local server and the Worker share code, but neither needs the other's own", async () => {
  const [local, worker] = await Promise.all([needs("src/local/index.ts"), needs("src/index.ts")]);
  for (const shared of ["src/site.ts", "src/server.ts", "src/vault-do.ts"]) {
    expect(local).toContain(shared);
    expect(worker).toContain(shared);
  }
  const oauth = "@cloudflare/workers-oauth-provider";
  expect(worker).toContain(oauth);
  expect(local.filter((f) => [oauth, "src/index.ts", "src/authorize.ts", "src/grants.ts"].includes(f))).toEqual([]);
  expect(worker.filter((f) => f.startsWith("src/local/") || f.startsWith("node:sqlite"))).toEqual([]);
});

it("installs as one small package without dependencies, and starts from there", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wilma-"));
  const env: NodeJS.ProcessEnv = { ...process.env, WILMA_MCP_APP_DIR: join(dir, "data") };
  // From `npm test`, and not for this npm
  for (const name of Object.keys(env)) if (name.startsWith("npm_")) delete env[name];
  try {
    const npm = (...args: string[]) => execFileSync("npm", args, { env, stdio: ["ignore", "pipe", "ignore"] });
    // The tests' own build, which other tests are running; for a release npm makes it (prepack)
    expect(pkg.scripts.prepack).toBe("npm run build:local");
    npm("pack", "--ignore-scripts", "--pack-destination", dir);
    expect(readdirSync(dir)).toEqual([`wilma-mcp-app-${pkg.version}.tgz`]);
    npm("install", "--offline", "--prefix", dir, join(dir, `wilma-mcp-app-${pkg.version}.tgz`));
    const installed = join(dir, "node_modules/wilma-mcp-app");
    const files = readdirSync(installed, { recursive: true, encoding: "utf8" }).filter((f) => statSync(join(installed, f)).isFile());
    expect(files.sort()).toEqual(["LICENSE", "README.md", "dist/local/LICENSES.txt", "dist/local/index.js", "package.json"]);
    expect(readdirSync(join(dir, "node_modules")).filter((f) => !f.startsWith("."))).toEqual(["wilma-mcp-app"]);
    const licences = readFileSync(join(installed, "dist/local/LICENSES.txt"), "utf8");
    for (const library of ["@wilm-ai/wilma-client", "@modelcontextprotocol/server", "cheerio", "src/vendor/wilmai"]) expect(licences).toContain(library);

    const NODE_OPTIONS = `--import ${pathToFileURL(resolve("test/support/no-internet.mjs"))}`;
    // As npx runs it: the server starts by that name too
    const command = spawn(process.execPath, [join(dir, "node_modules/.bin/wilma-mcp-app")], { env: { ...env, NODE_OPTIONS }, stdio: ["pipe", "pipe", "inherit"] });
    const params = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } };
    command.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params })}\n`);
    const [answer] = await once(command.stdout, "data");
    expect(JSON.parse(String(answer)).result.serverInfo).toMatchObject({ name: "wilma", version: pkg.version });
    command.stdin.end();
    expect(await once(command, "close")).toEqual([0, null]);
  } finally {
    execFileSync(process.execPath, ["dist/local/index.js", "reset"], { env, stdio: "ignore" });
    rmSync(dir, { recursive: true, force: true });
  }
});
