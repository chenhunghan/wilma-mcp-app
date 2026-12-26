import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env.js";
import { createServer } from "../src/server.js";

const guide = readFileSync("docs/muse.md", "utf8");

// Muse once filled registration_url with the token address, which fails with
// "Missing required parameters". The guide names Muse's own fields.
describe("docs/muse.md", () => {
  it("gives each Muse connector field its address", () => {
    expect(guide).toContain("`registration_url`: `https://<host>/register`");
    expect(guide).toContain("`authorization_url`: `https://<host>/authorize`");
  });

  it("says the token address is never the registration address", () => {
    expect(guide).toMatch(/`registration_url`[^\n]*never `\/token`/);
  });

  it("asks Muse to check the addresses before opening the sign-in link", () => {
    expect(guide).toContain("Before you open the sign-in link, check");
  });

  it("asks for no allow-list, and still for a yes before anything is sent", () => {
    expect(guide).not.toMatch(/allow-?list|\ballow\s+(these|it|them|all|the)\b/i);
    expect(guide).toMatch(/changes something in Wilma needs the user's yes each\s+time/);
  });
});

describe("what every assistant is told", () => {
  it("is to be proactive, also in routines, and never to wait until it's asked", async () => {
    const [there, here] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "1" });
    await Promise.all([createServer("test", {} as Env, "https://wilma.example").connect(here), client.connect(there)]);
    const { tools } = await client.listTools();
    // Assistants get the list from the server. One in the guide misses what an update adds.
    expect(tools.filter(({ name }) => guide.includes(name))).toEqual([]);
    for (const text of [client.getInstructions()!, guide]) {
      expect(text).toMatch(/be proactive/i);
      expect(text).toMatch(/without asking first/);
      expect(text).toMatch(/routine/);
    }
    for (const text of [client.getInstructions()!, guide, JSON.stringify(tools)]) {
      expect(text).not.toMatch(/only when (they|the user) asks?|unless the user asks|just asked/i);
    }
  });
});
