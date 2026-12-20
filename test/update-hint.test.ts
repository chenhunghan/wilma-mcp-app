import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env.js";
import { createServer } from "../src/server.js";
import { handleUpdates, updatesLink } from "../src/updates.js";

const template = readFileSync("docs/update-wilma-mcp-app.yml", "utf8");
const origin = "https://wilma.example.workers.dev";
const env = (UPDATES_OFF?: string, key = "a".repeat(64)) => ({ TOKEN_ENCRYPTION_KEY: key, UPDATES_OFF }) as unknown as Env;

async function instructions(link: string | null): Promise<string> {
  const server = createServer("test", {} as Env, origin, link);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(clientSide);
  return client.getInstructions() ?? "";
}

const get = (path: string, e: Env) => handleUpdates(new Request(`${origin}${path}`), e, template);

describe("the update hint in the server's instructions", () => {
  it("is absent while automatic updates are on", async () => {
    expect(await updatesLink(env(""), origin)).toBeNull();
    expect(await updatesLink(env(undefined), origin)).toBeNull();
    expect(await instructions(null)).not.toContain("Automatic updates");
  });

  it("asks the assistant to pass the user a short link while they're off", async () => {
    const link = await updatesLink(env("someone/my-copy#main"), origin);
    expect(link).toMatch(/^https:\/\/wilma\.example\.workers\.dev\/updates\/[\w-]{16}$/);
    const text = await instructions(link);
    expect(text).toContain(`Automatic updates are off for this server. Once, tell the user to open ${link}`);
    expect(text).toContain("Commit changes");
  });

  it("uses a link only this server's key can make", async () => {
    const a = await updatesLink(env("unknown"), origin);
    expect(await updatesLink(env("unknown"), origin)).toBe(a);
    expect(await updatesLink(env("unknown", "b".repeat(64)), origin)).not.toBe(a);
  });
});

describe("/updates/<token>", () => {
  it("sends the owner to GitHub's editor with the workflow filled in", async () => {
    const e = env("someone/my-copy#dev");
    const link = new URL((await updatesLink(e, origin))!);
    const res = await get(link.pathname, e);
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get("Location")!);
    expect(to.origin + to.pathname).toBe("https://github.com/someone/my-copy/new/dev");
    expect(to.searchParams.get("filename")).toBe(".github/workflows/update-wilma-mcp-app.yml");
    expect(to.searchParams.get("value")).toContain("name: Update wilma-mcp-app");
  });

  it("keeps a branch name that has a # in it", async () => {
    const e = env("someone/my-copy#fix#1");
    const res = await get(new URL((await updatesLink(e, origin))!).pathname, e);
    expect(new URL(res.headers.get("Location")!).pathname).toBe("/someone/my-copy/new/fix%231");
  });

  it("shows the steps by hand when the build couldn't tell the repository", async () => {
    const e = env("unknown");
    const res = await get(new URL((await updatesLink(e, origin))!).pathname, e);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(".github/workflows/update-wilma-mcp-app.yml");
    expect(html).toContain("docs/update-wilma-mcp-app.yml");
    expect(html).toContain("Commit changes");
  });

  it("is not found with a wrong token or once updates are on", async () => {
    const off = env("someone/my-copy#main");
    const path = new URL((await updatesLink(off, origin))!).pathname;
    expect((await get("/updates/AAAAAAAAAAAAAAAA", off)).status).toBe(404);
    expect((await get("/updates", off)).status).toBe(404);
    expect((await get(path, env(""))).status).toBe(404);
  });
});
