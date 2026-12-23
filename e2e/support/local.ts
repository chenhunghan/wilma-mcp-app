/**
 * The command people run on their own computer, as `npm run build:local` makes
 * it: started like an assistant starts it, with its data in a temporary folder
 * and a fake Wilma instead of the internet.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { startFakeInternet } from "./fake-internet.js";
import { ROOT } from "./worker.js";

const COMMAND = join(ROOT, "dist/local/index.js");

export function buildLocal(): void {
  execFileSync(process.execPath, [join(ROOT, "scripts/build-local.mjs")], { stdio: "inherit" });
}

export async function startLocal(answer: (request: Request) => Promise<Response>) {
  const internet = await startFakeInternet(answer);
  const dir = mkdtempSync(join(tmpdir(), "wilma-"));
  const env = {
    ...(process.env as Record<string, string>),
    WILMA_MCP_APP_DIR: dir,
    FAKE_INTERNET: internet.origin,
    NODE_OPTIONS: `--import ${pathToFileURL(join(ROOT, "test/support/no-internet.mjs"))}`,
  };
  const client = new Client({ name: "e2e", version: "1" }, { versionNegotiation: { mode: "auto" } });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [COMMAND], env, stderr: "inherit" }));
  const { content } = await client.callTool({ name: "wilma_account", arguments: {} });
  const { settingsPage } = JSON.parse((content as { text: string }[])[0].text) as { settingsPage: string };
  return {
    client,
    origin: new URL(settingsPage).origin,
    async dispose() {
      await client.close();
      // Also ends the server
      execFileSync(process.execPath, [COMMAND, "reset"], { env, stdio: "ignore" });
      rmSync(dir, { recursive: true, force: true });
      await internet.close();
    },
  };
}
