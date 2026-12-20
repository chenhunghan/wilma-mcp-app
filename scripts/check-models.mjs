#!/usr/bin/env node
/**
 * Checks every model in spec/ with TLA-ts: each must hold, and each must fail
 * with each of its `const BROKEN_… = false` switches turned on alone (so a
 * model can't pass by checking nothing). See spec/README.md.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = new URL("../spec/", import.meta.url).pathname;
const work = mkdtempSync(join(tmpdir(), "wilma-models-"));
writeFileSync(join(work, "package.json"), '{"type":"module"}\n');
const tla = new URL("../node_modules/tla-ts/dist/cli.js", import.meta.url).pathname;

function check(file) {
  const run = spawnSync(process.execPath, [tla, file, "-noTE", "-metadir", join(work, "meta")], { encoding: "utf8" });
  const out = `${run.stdout}${run.stderr}`;
  const violated = /is violated/.test(out);
  const clean = run.status === 0 && /No error has been found/.test(out);
  return { clean, violated, out };
}

let failed = 0;
for (const name of readdirSync(dir).filter((f) => f.endsWith(".ts")).sort()) {
  const source = readFileSync(join(dir, name), "utf8");
  const target = join(work, name);
  writeFileSync(target, source);
  const base = check(target);
  if (!base.clean) {
    failed += 1;
    console.error(`✗ ${name}: should hold\n${base.out.split("\n").slice(-40).join("\n")}`);
    continue;
  }
  const switches = [...source.matchAll(/^const (BROKEN_\w+) = false;/gm)].map((m) => m[1]);
  if (!switches.length) {
    failed += 1;
    console.error(`✗ ${name}: has no BROKEN_ switch`);
    continue;
  }
  for (const s of switches) {
    writeFileSync(target, source.replace(`const ${s} = false;`, `const ${s} = true;`));
    const broken = check(target);
    if (!broken.violated) {
      failed += 1;
      console.error(`✗ ${name}: still holds with ${s} on, so it doesn't check what it should\n${broken.out.split("\n").slice(-20).join("\n")}`);
    }
  }
  console.log(`✓ ${name}: holds; fails with ${switches.join(", ")}`);
}
rmSync(work, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
