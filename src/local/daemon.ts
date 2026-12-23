/**
 * The local server: one process for every assistant on this computer, as one
 * Worker is for all of them on Cloudflare. ./index.ts starts it and connects
 * each assistant to it; it ends by itself when nobody needs it.
 */
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { PassThrough, type Readable } from "node:stream";
import { StdioServerTransport, serveStdio } from "@modelcontextprotocol/server/stdio";
import { app, type Running } from "./app.js";
import { Objects } from "./objects.js";
import { isBroken, lock, Store } from "./storage.js";
import { serve } from "./web.js";

const CHECK_MS = 30_000;
export const ID_LENGTH = 32;

const databaseFile = (dir: string) => join(dir, "data.sqlite");
const lockFile = (dir: string) => join(dir, "lock");
const idFile = (dir: string) => join(dir, "server.id");

/**
 * Whether this is the id of the running server: its answer to a command that
 * can go on. It's new each time a server starts, and only this user can read
 * it. On Windows another user's program could take the server's place while
 * it's off, since a pipe isn't in the folder.
 */
export function isServerId(dir: string, answer: string): boolean {
  try {
    return answer.length === ID_LENGTH && answer === readFileSync(idFile(dir), "utf8");
  } catch {
    return false;
  }
}

/** Relative, since a socket's path can have only about 100 characters: enterFolder() comes first. */
export function socketPath(dir: string): string {
  const id = createHash("sha256").update(dir).digest("hex").slice(0, 16);
  return process.platform === "win32" ? `\\\\.\\pipe\\${app.name}-${id}` : "server.sock";
}

/** The data folder, for this user only. */
export function enterFolder(dir: string): void {
  process.umask(0o077);
  mkdirSync(dir, { recursive: true });
  if (process.platform !== "win32") chmodSync(dir, 0o700);
  process.chdir(dir);
}

/** Resolves when it's ready; false when another process already is the server. */
export async function runDaemon(dir: string, linger = Number(process.env["LOCAL_LINGER_MS"] ?? app.lingerMs)): Promise<boolean> {
  // Nothing is written anywhere, also not by a library: it could hold school data
  for (const method of ["debug", "info", "log", "warn", "error"] as const) console[method] = () => undefined;
  // As on Cloudflare: one that nobody waits for doesn't end the server for everyone
  process.on("unhandledRejection", () => undefined);
  const held = lock(lockFile(dir));
  if (!held) return false;
  const store = new Store(databaseFile(dir));

  const objects = new Objects<Running["env"]>(store, app.classes);
  const env = app.env((name) => objects.namespace(name), store.get("local", "pin") as string | undefined);
  objects.env = env;
  /** The last time an assistant left or a page was opened */
  let lastUsed = Date.now();
  const web = await serve((request) => {
    lastUsed = Date.now();
    return pages(request);
  }, Number(store.get("local", "port") ?? 0));
  store.put("local", "port", web.port);
  const running: Running = { env, origin: web.origin };
  const pages = app.pages(running, (pin) => {
    // Checked and kept without a pause between: of several sent at once, the first counts
    if (store.get("local", "pin") !== undefined) return false;
    store.put("local", "pin", pin);
    app.setPin(env, pin);
    objects.restart();
    return true;
  });

  /** The commands told to go on with this server: it doesn't end while one is connected */
  const users = new Set<Socket>();
  let ending = false;
  const id = randomBytes(ID_LENGTH / 2).toString("hex");
  writeFileSync(idFile(dir), id);
  const path = socketPath(dir);
  // Only the holder of the lock gets here, so a socket file is left from a crash
  if (process.platform !== "win32") rmSync(path, { force: true });
  const door = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    hear(socket, socket);
  });
  await new Promise<void>((resolve, reject) => door.once("error", reject).listen(path, resolve));

  function hear(socket: Socket, from: Readable): void {
    firstLine(socket, from, (line, rest) => {
      // The last answer may still be on its way: whoever comes now starts a new server
      if (ending) return void socket.destroy();
      lastUsed = Date.now();
      if (line.startsWith("version ")) {
        // An update: the newer command starts its own server, once nobody uses this one
        if (line !== `version ${app.version}` && !users.size) return stop(socket);
        // Counted before it hears so, on the connection it goes on with: nothing can end the server in between
        users.add(socket);
        socket.once("close", () => {
          users.delete(socket);
          lastUsed = Date.now();
        });
        socket.write(id);
        hear(socket, rest);
      } else if (line === "mcp") {
        serveStdio(() => app.server(running), { transport: new StdioServerTransport(rest, socket) });
      } else if (line === "setup") {
        app.setupUrl(running).then(
          (url) => socket.end(url ?? ""),
          () => socket.destroy(),
        );
      } else if (line === "reset") {
        store.clear();
        stop(socket, id);
      } else socket.destroy();
    });
  }

  function stop(last?: Socket, answer = ""): void {
    ending = true;
    // Before the lock goes: the next server makes its own
    if (process.platform !== "win32") rmSync(path, { force: true });
    store.close();
    // Also what keeps it until now: an object that nothing refers to is collected, which releases it
    held!.release();
    if (last) last.end(answer, () => process.exit(0));
    else process.exit(0);
  }
  setInterval(() => {
    if (!users.size && Date.now() - lastUsed >= linger) stop();
  }, Math.min(CHECK_MS, linger));
  return true;
}

/** Forgets what a server that ended left, also after a crash; false when one is running after all. */
export function clearData(dir: string): boolean {
  const held = lock(lockFile(dir));
  if (!held) return false;
  const file = databaseFile(dir);
  try {
    if (!existsSync(file)) return true;
    const store = new Store(file);
    try {
      store.clear();
    } finally {
      store.close();
    }
  } catch (err) {
    // After any other error the data is still good
    if (!isBroken(err)) throw err;
    for (const suffix of ["", "-journal"]) rmSync(file + suffix, { force: true });
  } finally {
    held.release();
  }
  return true;
}

/** The next line a command says, and the rest of what it sends. */
function firstLine(socket: Socket, from: Readable, then: (line: string, rest: PassThrough) => void): void {
  let seen = Buffer.alloc(0);
  const onData = (chunk: Buffer) => {
    seen = Buffer.concat([seen, chunk]);
    const end = seen.indexOf(10);
    if (end < 0) return void (seen.length > 64 && socket.destroy());
    from.off("data", onData);
    const rest = new PassThrough();
    rest.write(seen.subarray(end + 1));
    from.pipe(rest);
    then(seen.subarray(0, end).toString(), rest);
  };
  from.on("data", onData);
}
