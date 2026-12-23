import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { clearData } from "../../src/local/daemon.js";
import { lock } from "../../src/local/storage.js";

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "wilma-"));
  file = join(dir, "data.sqlite");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("a reset deletes a broken file, but never while a server has the folder: it could be the server's new one", () => {
  writeFileSync(file, "not a database".repeat(1000));
  const server = lock(join(dir, "lock"))!;
  expect(clearData(dir)).toBe(false);
  expect(existsSync(file)).toBe(true);
  server.release();
  expect(clearData(dir)).toBe(true);
  expect(existsSync(file)).toBe(false);
});

it("a reset keeps a file that isn't broken, whatever else is wrong, and gives the folder back", () => {
  const other = new DatabaseSync(file);
  other.exec("BEGIN EXCLUSIVE");
  expect(() => clearData(dir)).toThrow("locked");
  expect(existsSync(file)).toBe(true);
  other.close();
  expect(clearData(dir)).toBe(true);
  expect(existsSync(file)).toBe(true);
});
