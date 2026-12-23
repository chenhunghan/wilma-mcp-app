import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Objects } from "../../src/local/objects.js";
import { InUseError, Store } from "../../src/local/storage.js";

let dir: string;
let store: Store;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "wilma-"));
  store = new Store(join(dir, "data.sqlite"));
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Files in the data folder that still hold this text anywhere, whether or not a query finds it */
const holding = (text: string) => readdirSync(dir).filter((f) => readFileSync(join(dir, f)).includes(text));

describe("what the local server keeps", () => {
  it("is what was put in, by object and key", () => {
    store.put("a", "k1", { when: new Date(5), list: [1, null, "ä"], bytes: new Uint8Array([1, 2]) });
    store.put("a", "k2", "two");
    store.put("b", "k1", "other");
    expect(store.get("a", "k1")).toEqual({ when: new Date(5), list: [1, null, "ä"], bytes: new Uint8Array([1, 2]) });
    expect(store.get("a", "none")).toBeUndefined();
    expect([...store.list("a", "k")]).toEqual([["k1", store.get("a", "k1")], ["k2", "two"]]);
    expect(store.delete("a", "k1")).toBe(true);
    expect(store.delete("a", "k1")).toBe(false);
    expect(store.get("b", "k1")).toBe("other");
  });

  it("lists a prefix as it is, not as a pattern", () => {
    for (const key of ["a%1", "ab1", "A%1"]) store.put("o", key, key);
    expect([...store.list("o", "a%").keys()]).toEqual(["a%1"]);
  });

  it("belongs to one process: another gets InUseError, until this one closes it", () => {
    expect(() => new Store(join(dir, "data.sqlite"))).toThrow(InUseError);
    store.close();
    store = new Store(join(dir, "data.sqlite"));
  });

  it("leaves nothing of a deleted or replaced value in the files", () => {
    for (let i = 0; i < 50; i++) store.put("vault", `other${i}`, "x".repeat(300));
    store.put("vault", "login", "old-secret-value");
    store.put("vault", "login", "new-secret-value");
    expect(holding("old-secret-value")).toEqual([]);
    expect(holding("new-secret-value")).toEqual(["data.sqlite"]);
    store.delete("vault", "login");
    expect(holding("secret-value")).toEqual([]);
  });

  it("forgets everything at once", () => {
    for (let i = 0; i < 50; i++) store.put("vault", `k${i}`, `secret-value-${"y".repeat(300)}`);
    store.clear();
    expect(store.list("vault", "").size).toBe(0);
    expect(holding("secret-value")).toEqual([]);
  });
});

describe("Durable Objects in this process", () => {
  /** What the project's own class relies on: it reads, waits for storage, and writes. */
  class Counter {
    seen: unknown;
    constructor(
      private ctx: DurableObjectState,
      private env: { PIN?: string },
    ) {}
    async add() {
      const n = ((await this.ctx.storage.get<number>("n")) ?? 0) + 1;
      await this.ctx.storage.put("n", n);
      return n;
    }
    async keep(value: unknown) {
      return (this.seen = value);
    }
    async kept() {
      return this.seen;
    }
    async pin() {
      return this.env.PIN;
    }
    async fail() {
      throw new RangeError("no");
    }
  }
  type Stub = { [K in "add" | "keep" | "kept" | "pin" | "fail"]: (value?: unknown) => Promise<unknown> };
  let objects: Objects<{ PIN?: string }>;
  const stub = (name: string) => (objects.namespace("Counter") as { get(name: string): Stub }).get(name);
  beforeEach(() => {
    objects = new Objects(store, { Counter });
    objects.env = {};
  });

  it("count without gaps when called at the same time, and keep it when made again", async () => {
    const counts = await Promise.all(Array.from({ length: 50 }, () => stub("owner").add()));
    expect(counts).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect(await stub("other").add()).toBe(1);
    objects.restart();
    expect(await stub("owner").add()).toBe(51);
  });

  it("get and give copies", async () => {
    const value = { list: [1] };
    const call = stub("owner").keep(value);
    value.list.push(2);
    ((await call) as typeof value).list.push(3);
    expect(await stub("owner").kept()).toEqual({ list: [1] });
  });

  it("read the new PIN after a restart, and pass errors on", async () => {
    expect(await stub("owner").pin()).toBeUndefined();
    objects.env = { PIN: "1234" };
    expect(await stub("owner").pin()).toBeUndefined();
    objects.restart();
    expect(await stub("owner").pin()).toBe("1234");
    await expect(stub("owner").fail()).rejects.toThrow(RangeError);
  });
});
