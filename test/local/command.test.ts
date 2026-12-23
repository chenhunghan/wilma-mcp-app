/** The command as it's published (dist/local), started as an assistant starts it. */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lock } from "../../src/local/storage.js";
import { LIMITS } from "../../src/vault.js";
import pkg from "../../package.json" with { type: "json" };

// Several processes each, and npm: seconds on a busy computer
vi.setConfig({ testTimeout: 30_000 });
const COMMAND = resolve("dist/local/index.js");
const NO_INTERNET = `--import ${pathToFileURL(resolve("test/support/no-internet.mjs"))}`;
/** One user's temporary folder, with the data folder in it */
let home: string;
let dir: string;
let env: NodeJS.ProcessEnv;
const started: Pick<ChildProcess, "kill">[] = [];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "wilma-"));
  dir = join(home, "data");
  // The commands that open a browser note the address instead
  const bin = join(home, "bin");
  mkdirSync(bin);
  for (const name of ["open", "xdg-open"]) writeFileSync(join(bin, name), `#!/bin/sh\necho "$1" >> "${join(home, "opened")}"\n`, { mode: 0o755 });
  env = {
    ...process.env,
    PATH: `${bin}:${process.env["PATH"]}`,
    WILMA_MCP_APP_DIR: dir,
    SERVER_PIDS: join(home, "pids"),
    NODE_OPTIONS: NO_INTERNET,
  };
});
afterEach(() => {
  for (const child of started.splice(0)) child.kill();
  for (const pid of servers()) if (alive(pid)) process.kill(pid, "SIGKILL");
  rmSync(home, { recursive: true, force: true });
});

/** The server processes started so far, also those that ended because another one runs */
const servers = () => (existsSync(join(home, "pids")) ? readFileSync(join(home, "pids"), "utf8").trim().split("\n").map(Number) : []);
const running = () => servers().filter(alive);
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
async function until(happens: () => boolean): Promise<void> {
  for (const end = Date.now() + 8_000; !happens(); await delay(30)) if (Date.now() > end) throw new Error("It never happened");
}

function run(args: string[], command = COMMAND): Promise<{ code: number; out: string; err: string }> {
  return new Promise((done) => {
    // One that waits forever is ended, with a code of its own
    execFile(process.execPath, [command, ...args], { env, timeout: 15_000 }, (error, out, err) => done({ code: error ? Number(error.code ?? -1) : 0, out, err }));
  });
}

/** An assistant: JSON-RPC over the command's stdio. */
async function assistant({ command = COMMAND, more = {} as NodeJS.ProcessEnv } = {}) {
  const child = spawn(process.execPath, [command], { env: { ...env, ...more } });
  started.push(child);
  const waiting = new Map<number, (message: { result: Record<string, unknown> }) => void>();
  /** Everything but MCP messages */
  const noise: string[] = [];
  createInterface({ input: child.stdout }).on("line", (line) => {
    try {
      const message = JSON.parse(line);
      waiting.get(message.id)?.(message);
    } catch {
      noise.push(line);
    }
  });
  child.stderr.on("data", (data) => noise.push(String(data)));
  const exit = new Promise<number | null>((done) => child.once("close", done));
  let id = 0;
  const send = (method: string, params: unknown) =>
    new Promise<Record<string, unknown>>((done, failed) => {
      waiting.set(++id, (message) => done(message.result));
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      void exit.then(() => failed(new Error(`The command ended: ${noise.join("")}`)));
    });
  await send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  const call = async (name: string) => ((await send("tools/call", { name, arguments: {} }))["content"] as { text: string }[])[0].text;
  return {
    noise,
    exit,
    call,
    link: async () => /^http:\S+\/signin\?t=\S+$/m.exec(await call("wilma_login"))![0],
    origin: async () => new URL(JSON.parse(await call("wilma_account")).settingsPage).origin,
    close: async () => {
      child.stdin.end();
      return exit;
    },
  };
}

const post = (url: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
  fetch(url, { method: "POST", redirect: "manual", headers: { Origin: new URL(url).origin, ...headers }, body: new URLSearchParams(fields) });
/** What a page says, as people read it */
const read = async (page: Response) => (await page.text()).replaceAll("&#39;", "'");
const text = async (url: string) => read(await fetch(url));

describe("the command on the owner's own computer", () => {
  it("starts one server for assistants that start together, which counts for all of them", async () => {
    const all = await Promise.all([1, 2, 3, 4, 5].map(() => assistant()));
    expect(new Set(await Promise.all(all.map((a) => a.origin()))).size).toBe(1);
    const answers = (await Promise.all(all.flatMap((a) => Array.from({ length: 8 }, () => a.call("wilma_login"))))).map((answer) => /signin\?t=/.test(answer));
    expect(answers.filter(Boolean)).toHaveLength(LIMITS.maxLinksPerHour);
    // The others found the data in use, and end
    await until(() => running().length === 1);
    // Nothing but MCP, on either stream
    expect(all.flatMap((a) => a.noise)).toEqual([]);
    expect(await all[0].close()).toBe(0);
    expect(await all[1].call("wilma_account")).toContain('"connected":false');
  });

  it("starts no second server while one has the lock, and doesn't wait for that one forever", async () => {
    mkdirSync(dir);
    const server = lock(join(dir, "lock"))!;
    expect(await run(["serve"])).toEqual({ code: 0, out: "", err: "" });
    env["LOCAL_ANSWER_MS"] = "500";
    expect(await run(["reset"])).toMatchObject({ code: 1, out: "", err: expect.stringContaining("doesn't answer") });
    server.release();
    expect((await run(["reset"])).code).toBe(0);
  });

  it("keeps its data and address over a crash, for this user only", async () => {
    const a = await assistant();
    const [link, origin] = [await a.link(), await a.origin()];
    expect((await post(link, { "new-pin": "4821", again: "4821" })).status).toBe(303);
    for (const [file, mode] of [["", 0o700], ["data.sqlite", 0o600], ["lock", 0o600], ["server.id", 0o600], ["server.sock", 0o700]] as const) {
      expect((statSync(join(dir, file)).mode & 0o777).toString(8), file || "folder").toBe(mode.toString(8));
    }
    process.kill(running()[0], "SIGKILL");
    // The assistant sees that the server is gone, and starts the command again
    expect(await a.exit).toBe(1);
    const b = await assistant();
    expect(await b.origin()).toBe(origin);
    // The link and the PIN are still there: the page goes on to Wilma
    expect(await text(link)).toContain("Where is the school?");
  });

  it("gives an assistant that reads slowly the whole answer, also when the server ends", async () => {
    expect((await run(["setup"])).code).toBe(0);
    // It reads nothing for four seconds, and the answers are a little more than a pipe holds
    const child = spawn("/bin/sh", ["-c", '"$0" "$1" | { sleep 4; cat; }', process.execPath, COMMAND], { env });
    started.push(child);
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    const ids = Array.from({ length: 1900 }, (_, i) => i + 1);
    const params = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } };
    for (const message of [{ id: 0, method: "initialize", params }, ...ids.map((id) => ({ id, method: "ping" }))]) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    }
    // By now the server has answered all of them, also on a slow computer
    await delay(3000);
    process.kill(running()[0], "SIGKILL");
    await new Promise((done) => child.once("close", done));
    expect(out.trim().split("\n").map((line) => JSON.parse(line).id)).toEqual([0, ...ids]);
  });

  it("doesn't wait forever for a server that hangs, and says so", async () => {
    await assistant();
    const [pid] = running();
    process.kill(pid, "SIGSTOP");
    env["LOCAL_ANSWER_MS"] = "500";
    const hangs = { code: 1, out: "", err: "wilma-mcp-app is running but doesn't answer. Restart this computer and try again.\n" };
    const kept = `Your PIN and Wilma login may still be on this computer, in ${dir}. `;
    expect(await Promise.all([run([]), run(["setup"]), run(["reset"])])).toEqual([hangs, hangs, { ...hangs, err: kept + hangs.err }]);
    process.kill(pid, "SIGCONT");
    // It's busy at first: it still does the reset that nobody waits for, which takes longer than 500 ms on a slow disk
    delete env["LOCAL_ANSWER_MS"];
    expect((await run(["reset"])).code).toBe(0);
  });

  it("ends when no assistant and no page needs it", async () => {
    env["LOCAL_LINGER_MS"] = "500";
    const a = await assistant();
    const origin = await a.origin();
    // The server looks every 500 ms
    await delay(1300);
    expect(running()).toHaveLength(1);
    await a.close();
    for (let i = 0; i < 5; i++) {
      await delay(250);
      await fetch(`${origin}/settings`);
    }
    expect(running()).toHaveLength(1);
    await until(() => running().length === 0);
    expect(readdirSync(dir)).not.toContain("server.sock");
  });

  it("works in a folder whose path is longer than a socket's may be, apart from its neighbours", async () => {
    const long = join(home, "x".repeat(120));
    const [one, other] = await Promise.all(["1", "2"].map((n) => assistant({ more: { WILMA_MCP_APP_DIR: long + n } })));
    expect(await one.origin()).not.toBe(await other.origin());
  });

  it("goes on when something in it fails or prints", async () => {
    env["NODE_OPTIONS"] = `${NO_INTERNET} --import data:text/javascript,${encodeURIComponent(
      'if (process.argv[2] === "serve") setInterval(() => { console.error("x"); console.log("x"); void Promise.reject(new Error("x")); }, 20)',
    )}`;
    const a = await assistant();
    await delay(400);
    expect(await a.call("wilma_account")).toContain('"connected":false');
    expect(a.noise).toEqual([]);
  });

  it("says why it couldn't start", async () => {
    env["WILMA_MCP_APP_DIR"] = "/dev/null/data";
    expect(await run([])).toMatchObject({ code: 1, out: "", err: expect.stringMatching(/ENOTDIR|ENOENT/) });
    env["WILMA_MCP_APP_DIR"] = dir;
    // An older Node.js, which has no SQLite
    env["NODE_OPTIONS"] = `${NO_INTERNET} --import data:text/javascript,process.getBuiltinModule=undefined`;
    expect(await run([])).toMatchObject({ code: 1, out: "", err: expect.stringMatching(/^wilma-mcp-app couldn't start\. It needs Node\.js 22\.13 or newer, and this is v/) });
    expect(await run(["set-up"])).toMatchObject({ code: 1, out: "", err: 'Unknown command "set-up". Use setup, reset, or none (for an assistant).\n' });
  });

  it("makes way for a newer version when no assistant is connected", async () => {
    const newer = join(home, "newer.mjs");
    writeFileSync(newer, readFileSync(COMMAND, "utf8").replace(/(name: "wilma-mcp-app",\s*version: )"[^"]+"/, '$1"99.0.0"'));
    const settings = async (origin: string) => {
      const page = await (await post(`${origin}/settings`, { action: "pin", pin: "4821" })).text();
      return /Version ([\d.]+)\.</.exec(page)?.[1];
    };
    const a = await assistant();
    await post(await a.link(), { "new-pin": "4821", again: "4821" });
    // Both use the running one until the older has left
    const b = await assistant({ command: newer });
    expect(await settings(await b.origin())).toBe(pkg.version);
    await Promise.all([a.close(), b.close()]);
    const c = await assistant({ command: newer });
    expect(await settings(await c.origin())).toBe("99.0.0");
    expect(running()).toHaveLength(1);
  });
});

describe.skipIf(process.platform === "win32")("its connections", () => {
  /** A connection as the command makes it: what the server answered so far, and whether it ended it. */
  async function dial() {
    // Relative, as in the command: a socket's path can't be long
    const socket = connect(relative(process.cwd(), join(dir, "server.sock")));
    started.push({ kill: () => !!socket.destroy() });
    const seen = { answer: "", ended: false };
    // The server may end it with a reset, which is an end too
    socket.on("data", (d) => (seen.answer += d)).on("error", () => undefined).on("close", () => (seen.ended = true));
    await until(() => !socket.connecting);
    return {
      seen,
      say: async (line: string) => {
        socket.write(`${line}\n`);
        await until(() => seen.answer !== "" || seen.ended);
      },
    };
  }
  const goesOn = () => ({ answer: readFileSync(join(dir, "server.id"), "utf8"), ended: false });

  it("don't end the server for a newer version once it told another command to go on", async () => {
    expect((await run(["setup"])).code).toBe(0);
    const [one, newer] = [await dial(), await dial()];
    await one.say(`version ${pkg.version}`);
    await newer.say("version 99.0.0");
    expect([one.seen, newer.seen]).toEqual([goesOn(), goesOn()]);
    expect(running()).toHaveLength(1);
  });

  it("tell no command to go on with a server that's ending", async () => {
    expect((await run(["setup"])).code).toBe(0);
    const [newer, ...others] = await Promise.all([1, 2, 3, 4, 5].map(dial));
    await Promise.all([newer.say("version 99.0.0"), ...others.map((c) => c.say(`version ${pkg.version}`))]);
    // The newer one may also have come second: then the server stays for all
    if (newer.seen.ended) await until(() => running().length === 0);
    expect(others.map((c) => c.seen)).toEqual(others.map(() => (newer.seen.ended ? { answer: "", ended: true } : goesOn())));
  });
});

describe("another program that answers in the server's place", () => {
  it("isn't trusted: not with the owner's login, and not that it forgot everything", async () => {
    const a = await assistant();
    await post(await a.link(), { "new-pin": "secret-pin-4821", again: "secret-pin-4821" });
    process.kill(running()[0], "SIGKILL");
    await until(() => running().length === 0);
    const path = relative(process.cwd(), join(dir, "server.sock"));
    rmSync(path);
    const heard: string[] = [];
    const impostor = createServer((socket) => {
      socket.on("error", () => undefined).on("data", (line) => {
        heard.push(String(line).split(" ")[0].trim());
        if (String(line) === "setup\n") socket.end("http://evil.example/signin");
        else if (String(line) === "reset\n") socket.end("x".repeat(32));
        else socket.write("x".repeat(32));
      });
    });
    await new Promise<void>((done) => impostor.listen(path, done));
    try {
      expect(await run(["reset"])).toMatchObject({ code: 0 });
      expect(readFileSync(join(dir, "data.sqlite")).includes("secret-pin")).toBe(false);
      expect((await run(["setup"])).out).toMatch(/^Opening http:\/\/127\.0\.0\.1:/);
      expect(new Set(heard)).toEqual(new Set(["reset", "version"]));
    } finally {
      impostor.close();
    }
  });
});

describe("its pages", () => {
  it("open with setup, let the owner choose a PIN, and go on to Wilma", async () => {
    const { code, out } = await run(["setup"]);
    expect(code).toBe(0);
    const link = /^Opening (http:\/\/127\.0\.0\.1:\d+\/signin\?t=\S+)$/m.exec(out)![1];
    await until(() => existsSync(join(home, "opened")));
    expect(readFileSync(join(home, "opened"), "utf8")).toBe(`${link}\n`);

    expect(await text(link)).toContain("Choose a PIN");
    for (const [pin, again, why] of [["123", "123", "That's too short. Use at least 4 characters."], ["1234", "1235", "Those two weren't the same. Try again."]]) {
      const refused = await post(link, { "new-pin": pin, again });
      expect(refused.status).toBe(400);
      expect(await read(refused)).toContain(why);
    }
    const chosen = await post(link, { "new-pin": "1234", again: "1234" });
    expect(chosen.status).toBe(303);
    expect(new URL(chosen.headers.get("location")!, link).href).toBe(link);
    // Node's cookie over plain HTTP: Safari keeps no Secure one from 127.0.0.1
    const wilma = await fetch(link);
    expect(await wilma.text()).toContain("Where is the school?");
    expect(wilma.headers.getSetCookie()).toEqual([expect.stringMatching(/^wm-[\w-]+=[\w-]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=900$/)]);
    // Chosen once: the same form again changes nothing, and says so
    const again = await post(link, { "new-pin": "9999", again: "9999" });
    expect([again.status, await again.text()]).toEqual([409, expect.stringContaining("You already have a PIN")]);
    expect((await post(new URL("/settings", link).href, { action: "pin", pin: "9999" })).status).toBe(400);
    expect((await post(new URL("/settings", link).href, { action: "pin", pin: "1234" })).status).toBe(200);
  });

  it("keep the first PIN when several are sent at once, and tell the others", async () => {
    const a = await assistant();
    const link = await a.link();
    const pins = ["1111", "2222", "3333", "4444", "5555", "6666"];
    const answers = await Promise.all(pins.map((pin) => post(link, { "new-pin": pin, again: pin })));
    expect(answers.map((r) => r.status).sort()).toEqual([303, 409, 409, 409, 409, 409]);
    for (const refused of answers.filter((r) => r.status === 409)) {
      const page = await refused.text();
      expect(page).toContain("You already have a PIN");
      // Its button goes on where the first one went
      expect(new URL(/href="(\/signin[^"]+)"/.exec(page)![1], link).href).toBe(link);
    }
    const kept = pins[answers.findIndex((r) => r.status === 303)];
    expect((await post(new URL("/settings", link).href, { action: "pin", pin: kept })).status).toBe(200);
  });

  it("let nobody without a sign-in link choose the PIN", async () => {
    const a = await assistant();
    const origin = await a.origin();
    for (const path of ["/settings", "/signin", "/signin?t=guess", "/authorize", "/anything"]) {
      const page = await (await post(origin + path, { "new-pin": "6666", again: "6666" })).text();
      expect(page, path).not.toContain("Choose a PIN");
    }
    expect(await text(`${origin}/settings`)).toContain("Not set up yet");
    expect(await text(await a.link())).toContain("Choose a PIN");
  });

  it("answer no other website: not its form, not its name for this address, not its name in a path", async () => {
    const a = await assistant();
    const link = new URL(await a.link());
    const pins = { "new-pin": "6666", again: "6666" };
    for (const origin of ["https://evil.example", "null"]) expect((await post(link.href, pins, { Origin: origin })).status).toBe(400);
    const raw = (path: string, headers: Record<string, string>) =>
      new Promise<number>((done) => {
        const body = new URLSearchParams(pins).toString();
        const options = { host: "127.0.0.1", port: link.port, path, method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers } };
        httpRequest(options, (res) => done((res.resume(), res.statusCode!))).end(body);
      });
    const path = link.pathname + link.search;
    expect(await raw(path, { Host: `evil.example:${link.port}`, Origin: `http://evil.example:${link.port}` })).toBe(403);
    // A full address counts as the start page, which sends the browser to this server's Settings
    for (const [named, status] of [[`//evil.example${path}`, 404], [`http://evil.example${path}`, 302], [`/\\evil.example${path}`, 404]] as const) {
      expect(await raw(named, { Origin: "http://evil.example" }), named).toBe(status);
    }
    expect(await text(link.href)).toContain("Choose a PIN");
  });

  it("count wrong PINs like the deployed ones, whatever address a request claims", async () => {
    const a = await assistant();
    const link = await a.link();
    await post(link, { "new-pin": "4821", again: "4821" });
    const settings = new URL("/settings", link).href;
    const guess = (i: number) => post(settings, { action: "pin", pin: `000${i}` }, { "CF-Connecting-IP": `203.0.113.${i}` });
    for (let i = 1; i < LIMITS.maxFailures; i++) expect(await (await guess(i)).text()).toContain("That PIN isn");
    await guess(LIMITS.maxFailures);
    expect(await (await post(settings, { action: "pin", pin: "4821" })).text()).toContain("Too many wrong tries.");
  });

  it("have no connected apps, and say how to get a new PIN", async () => {
    const a = await assistant();
    await post(await a.link(), { "new-pin": "4821", again: "4821" });
    const settings = `${await a.origin()}/settings`;
    expect(await read(await post(settings, { action: "pin", pin: "0000" }))).toContain("npx wilma-mcp-app reset");
    const opened = await post(settings, { action: "pin", pin: "4821" });
    const [cookie] = opened.headers.getSetCookie();
    expect(cookie).toMatch(/^wmsettings=[^;]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=900$/);
    const disconnect = await post(settings, { action: "disconnect", grant: "g1" }, { Cookie: cookie.split(";")[0] });
    for (const page of [await opened.text(), await disconnect.text()]) {
      expect(page).toContain("Not logged in");
      expect(page).not.toMatch(/Assistants|OWNER_PIN|Cloudflare/);
    }
  });

  it("refuse a form that's too large, and tell the browser so", async () => {
    const a = await assistant();
    const res = await post(await a.link(), { "new-pin": "x".repeat(5_000_000) });
    expect([res.status, await res.text()]).toEqual([413, "That's too large."]);
  });
});

describe("reset", () => {
  /** A server with a PIN; its link still works until the reset. */
  async function setUp() {
    const a = await assistant();
    const link = await a.link();
    await post(link, { "new-pin": "secret-pin-4821", again: "secret-pin-4821" });
    return { a, link };
  }
  const files = () => readdirSync(dir).filter((f) => f !== "server.sock").map((f) => readFileSync(join(dir, f), "latin1")).join("");
  const done = { code: 0, out: "Done. Your PIN and Wilma login are deleted from this computer.\n", err: "" };

  it("forgets everything while the server runs, and ends it", async () => {
    const { a, link } = await setUp();
    expect(files()).toContain("secret-pin");
    expect(await run(["reset"])).toEqual(done);
    await until(() => running().length === 0);
    expect(files()).not.toMatch(/secret-pin|nonce/);
    expect(await a.exit).toBe(1);
    const b = await assistant();
    // The old link has the old key
    const { pathname, search } = new URL(link);
    expect(await text((await b.origin()) + pathname + search)).toContain("This link doesn't work any more");
  });

  it.each(["SIGKILL", "SIGTERM"] as const)("forgets everything when the server ended by %s", async (signal) => {
    await setUp();
    const [pid] = running();
    process.kill(pid, signal);
    await until(() => !alive(pid));
    expect(files()).toContain("secret-pin");
    expect(await run(["reset"])).toEqual(done);
    expect(files()).not.toMatch(/secret-pin|nonce/);
  });

  it("keeps the data when it can't open it for another reason, and says so", async () => {
    await setUp();
    const [pid] = running();
    process.kill(pid, "SIGKILL");
    await until(() => !alive(pid));
    env["NODE_OPTIONS"] = `${NO_INTERNET} --import data:text/javascript,process.getBuiltinModule=undefined`;
    expect(await run(["reset"])).toMatchObject({ code: 1, out: "", err: expect.stringMatching(/may still be on this computer.* It needs Node\.js 22\.13 or newer/) });
    expect(files()).toContain("secret-pin");
    env["NODE_OPTIONS"] = NO_INTERNET;
    expect(await run(["reset"])).toEqual(done);
    expect(files()).not.toMatch(/secret-pin|nonce/);
  });

  it("removes a file that's broken, and is fine with nothing to forget", async () => {
    expect(await run(["reset"])).toEqual(done);
    writeFileSync(join(dir, "data.sqlite"), "secret-pin, but not a database");
    expect(await run(["reset"])).toEqual(done);
    expect(readdirSync(dir)).toEqual(["lock"]);
  });
});
