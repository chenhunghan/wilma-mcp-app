import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");

describe("release-please", () => {
  const config = JSON.parse(read("release-please-config.json"));
  const manifest = JSON.parse(read(".release-please-manifest.json"));
  const pkg = JSON.parse(read("package.json"));

  it("releases the node package at the root", () => {
    expect(config["release-type"]).toBe("node");
    expect(Object.keys(config.packages)).toEqual(["."]);
  });

  it("tags wilma-mcp-app-vX.Y.Z, which the updater downloads", () => {
    // The tag is "<package name>-v<version>"
    expect(pkg.name).toBe("wilma-mcp-app");
    expect(config["include-component-in-tag"]).not.toBe(false);
    expect(read("docs/update-wilma-mcp-app.yml")).toContain(`refs/tags/${pkg.name}-v$1`);
  });

  it("starts from package.json's version", () => {
    expect(manifest).toEqual({ ".": pkg.version });
  });

  it("runs only upstream", () => {
    expect(read(".github/workflows/release-please.yml")).toContain(
      "if: github.repository == 'chenhunghan/wilma-mcp-app'",
    );
  });
});
