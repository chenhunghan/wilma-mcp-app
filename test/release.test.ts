import { existsSync, readFileSync } from "node:fs";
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

  // GitHub refuses workflow files from tokens without the workflow scope,
  // so a person adds this file; the check runs once it's there.
  const workflow = ".github/workflows/release-please.yml";
  it.skipIf(!existsSync(workflow))("runs only upstream", () => {
    expect(read(workflow)).toContain(
      "if: github.repository == 'chenhunghan/wilma-mcp-app'",
    );
  });

  it.skipIf(!existsSync(workflow))("publishes to npm upstream only, for a release only, and without a stored token", () => {
    const job = read(workflow).split("\n  npm:\n")[1];
    expect(job).toContain("if: github.repository == 'chenhunghan/wilma-mcp-app' && needs.release-please.outputs.release_created == 'true'\n");
    expect(job).toContain("id-token: write");
    expect(job).toContain("run: npm publish --access public\n");
    expect(read(workflow)).not.toMatch(/NODE_AUTH_TOKEN|NPM_TOKEN/);
    // npm refuses a trusted publish from another repository than the package names
    expect(pkg.repository.url).toBe("git+https://github.com/chenhunghan/wilma-mcp-app.git");
    expect(pkg.private).toBeUndefined();
  });
});

describe("the command for people's own computers", () => {
  it.skipIf(!existsSync(".github/workflows/ci.yml"))("is tested on the oldest Node.js that package.json allows", () => {
    const { engines } = JSON.parse(read("package.json"));
    const oldest = /^>=(\d+\.\d+)$/.exec(engines.node)![1];
    expect(read(".github/workflows/ci.yml")).toContain(`node: ["${oldest}.0", `);
  });
});
