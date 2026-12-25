import type { McpServer } from "@modelcontextprotocol/server";
import { setDefaultTransport } from "@wilm-ai/wilma-client/core";
import { afterEach, expect, it, vi } from "vitest";
import { FakeWilma, WILMA_HOST } from "../e2e/support/fake-wilma.js";
import { workersTransport } from "../src/transport.js";
import { WilmaAccess } from "../src/vendor/wilmai/agent-data.js";
import { registerWilmaTools } from "../src/vendor/wilmai/mcp-tools.js";

afterEach(() => vi.unstubAllGlobals());

// In the fake school, as maybe in a real one, both children have a printout 7
it.each([
  ["the child asked for", { id: "7", student: "Eetu" }, "Virtanen Eetu"],
  ["the first child who has it, when none is named", { id: "7" }, "Virtanen Aino"],
])("a printout's answer says whose it is: %s", async (_, args, name) => {
  const account = { username: "parent", password: "pw-1" };
  const wilma = new FakeWilma([account]);
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => wilma.fetch(new Request(url, init)));
  setDefaultTransport(workersTransport(new Set()));
  const access = new WilmaAccess({ profile: { baseUrl: `https://${WILMA_HOST}`, ...account } });

  const tools = new Map<string, (args: object) => Promise<{ content: { text: string }[] }>>();
  const server = { registerTool: (tool: string, _config: object, run: never) => tools.set(tool, run) } as unknown as McpServer;
  registerWilmaTools(server, { withAccess: (run) => run(access) });
  const { content } = await tools.get("wilma_get_printout")!(args);
  expect(JSON.parse(content[0].text)).toMatchObject({ printoutId: "7", student: { name } });
});
