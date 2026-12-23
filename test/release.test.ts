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
  /** Each job of the workflow, as text */
  const jobs = (): Record<string, string> => {
    const [, ...parts] = read(workflow).split("\njobs:\n")[1].split(/^ {2}([\w-]+):$/m);
    return Object.fromEntries(parts.flatMap((name, i) => (i % 2 ? [] : [[name, parts[i + 1]]])));
  };
  const upstream = "github.repository == 'chenhunghan/wilma-mcp-app'";

  it.skipIf(!existsSync(workflow))("runs only upstream", () => {
    expect(jobs()["release-please"]).toContain(`\n    if: ${upstream}\n`);
  });

  it.skipIf(!existsSync(workflow))("packs and publishes only what was released, and without a stored token", () => {
    const { package: pack, npm } = jobs();
    for (const job of [pack, npm]) expect(job).toContain(`\n    if: ${upstream} && needs.release-please.outputs.release_created == 'true'\n`);
    expect(pack).toContain("ref: ${{ needs.release-please.outputs.tag_name }}\n");
    expect(pack).toContain("run: npx vitest run test/local\n");
    expect(read(workflow)).not.toMatch(/NODE_AUTH_TOKEN|NPM_TOKEN/);
    // npm refuses a trusted publish from another repository than the package names
    expect(pkg.repository.url).toBe("git+https://github.com/chenhunghan/wilma-mcp-app.git");
    expect(pkg.private).toBeUndefined();
  });

  it.skipIf(!existsSync(workflow))("runs no dependency's code where publishing is allowed", () => {
    const { "release-please": release, package: pack, npm } = jobs();
    expect(pack).toContain("permissions:\n      contents: read\n    steps:");
    expect(npm).toContain("permissions:\n      id-token: write\n    steps:");
    expect(release + pack).not.toContain("id-token");
    // Only GitHub's own actions, and npm itself
    expect([...npm.matchAll(/- (?:name: .*\n +)?(uses|run): (.*)/g)].map((m) => m[2])).toEqual([
      "actions/setup-node@v7",
      "actions/download-artifact@v8",
      "npm publish ./wilma-mcp-app-*.tgz --access public",
    ]);
  });

  it.skipIf(!existsSync(workflow))("tells the MCP registry about a release, and runs nothing there but its tool", () => {
    const { registry } = jobs();
    expect(registry).toContain("needs: [release-please, npm]");
    expect(registry).toContain(`\n    if: ${upstream} && needs.release-please.outputs.release_created == 'true'\n`);
    expect(registry).toContain("ref: ${{ needs.release-please.outputs.tag_name }}\n");
    expect(registry).toContain("permissions:\n      contents: read\n      id-token: write\n    steps:");
    expect(registry).toMatch(/\b[0-9a-f]{64} .*sha256sum --check/);
    expect(registry).not.toMatch(/secrets\.|\bnpx\b|\bnpm (ci|install|run|publish)/);
  });
});

describe("server.json, for the MCP registry", () => {
  const server = JSON.parse(read("server.json"));
  const config = JSON.parse(read("release-please-config.json"));
  const pkg = JSON.parse(read("package.json"));

  it("names the npm package, which names it back", () => {
    expect(server.name).toBe(`io.github.chenhunghan/${pkg.name}`);
    expect(pkg.mcpName).toBe(server.name);
    expect(server.packages).toEqual([
      { registryType: "npm", identifier: pkg.name, version: pkg.version, transport: { type: "stdio" } },
    ]);
  });

  it("gets every release's version", () => {
    expect(server.version).toBe(pkg.version);
    expect(config.packages["."]["extra-files"]).toEqual(
      ["$.version", "$.packages[0].version"].map((jsonpath) => ({ type: "json", path: "server.json", jsonpath })),
    );
  });

  // An address would look like a server that anyone can connect to
  it("says that it's unofficial and run by each person, and gives no address", () => {
    expect(server.description).toMatch(/^Unofficial: .*You run it yourself\.$/);
    expect(server.description.length).toBeLessThanOrEqual(100);
    expect(server.remotes).toBeUndefined();
  });
});

describe("the command for people's own computers", () => {
  it.skipIf(!existsSync(".github/workflows/ci.yml"))("is tested on the oldest Node.js that package.json allows", () => {
    const { engines } = JSON.parse(read("package.json"));
    const oldest = /^>=(\d+\.\d+)$/.exec(engines.node)![1];
    expect(read(".github/workflows/ci.yml")).toContain(`node: ["${oldest}.0", `);
  });
});
