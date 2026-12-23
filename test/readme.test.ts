import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env.js";
import { landing } from "../src/landing.js";

const readme = readFileSync("README.md", "utf8");
const host = "wilma-mcp-app.example.workers.dev";

function decode(html: string): string {
  return html.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&amp;", "&");
}

describe("README", () => {
  it("has the Deploy to Cloudflare button for this repository", () => {
    expect(readme).toContain(
      "(https://deploy.workers.cloudflare.com/?url=https://github.com/chenhunghan/wilma-mcp-app)",
    );
  });

  it("shows the Muse prompt exactly as the Worker's page does", async () => {
    const env = { OWNER_PIN: "4821" } as unknown as Env;
    const html = decode(await (await landing(new Request(`https://${host}/?for=muse`), env, "0.0.0")).text());
    const prompt = /data-copy="(Install wilma-mcp-app\.[^"]+)"/.exec(html)?.[1]?.replaceAll(host, "wilma-mcp-app.<you>.workers.dev");
    expect(prompt).toBeDefined();
    expect(readme).toContain(`\n  ${prompt}\n`);
  });

  it("links the developer docs", () => {
    expect(readme).toContain("(docs/developers.md)");
  });
});
