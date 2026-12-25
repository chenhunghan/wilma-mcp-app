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
});

describe("what every assistant is told", () => {
  it("is to be proactive, also in routines, and never to wait until it's asked", async () => {
    const [there, here] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "1" });
    await Promise.all([createServer("test", {} as Env, "https://wilma.example").connect(here), client.connect(there)]);
    const { tools } = await client.listTools();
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
