/**
 * The command an assistant starts (`npx -y wilma-mcp-app`): connects it to the
 * local server over stdio, starting that first if it isn't running. For an
 * assistant it writes nothing of its own to stdout, which belongs to MCP.
 *
 *   wilma-mcp-app        for assistants
 *   wilma-mcp-app setup  opens the page where the owner logs in to Wilma
 *   wilma-mcp-app reset  forgets everything kept on this computer
 */
import { spawn } from "node:child_process";
import { connect, type Socket } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { app } from "./app.js";
import { clearData, enterFolder, ID_LENGTH, isServerId, runDaemon, socketPath } from "./daemon.js";

const START_MS = 15_000;
/** The server answers at once, unless it hangs */
const ANSWER_MS = Number(process.env["LOCAL_ANSWER_MS"] ?? 10_000);

const dir = resolve(process.env[app.dirVariable] ?? join(homedir(), `.${app.name}`));

const dial = () =>
  new Promise<Socket | null>((done) => {
    const socket = connect(socketPath(dir));
    socket.once("connect", () => done(socket)).once("error", () => done(null));
  });

const noAnswer = () => new Error(`${app.name} is running but doesn't answer. Restart this computer and try again.`);

/** What the server says to this: so many characters, or all until it ends the connection. */
function ask(socket: Socket, what: string, length = Infinity): Promise<string> {
  return new Promise((done, failed) => {
    let answer = "";
    const timer = setTimeout(() => {
      socket.destroy();
      failed(noAnswer());
    }, ANSWER_MS);
    const onData = (chunk: Buffer) => {
      answer += chunk;
      if (answer.length >= length) end();
    };
    const end = () => {
      clearTimeout(timer);
      socket.off("data", onData).off("close", end);
      done(answer);
    };
    socket.on("data", onData).once("close", end);
    socket.write(`${what}\n`);
  });
}

/** A connection to this user's server, which stays; null when there's none, or when it ends for this newer version. */
async function enter(): Promise<Socket | null> {
  const socket = await dial();
  if (!socket || isServerId(dir, await ask(socket, `version ${app.version}`, ID_LENGTH))) return socket;
  socket.destroy();
  return null;
}

/** A connection to the server, started if needed. */
async function reach(): Promise<Socket> {
  const running = await enter();
  if (running) return running;
  let error = "";
  let ended: number | undefined;
  const start = () => {
    ended = undefined;
    // On its own, so it outlives this assistant. Its first error comes back here.
    const child = spawn(process.execPath, [process.argv[1], "serve"], {
      detached: true,
      cwd: homedir(),
      env: { ...process.env, [app.dirVariable]: dir },
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
    });
    child.stderr.on("data", (d: Buffer) => (error += d));
    child.once("error", (err) => {
      error = err.message;
      ended = 1;
    });
    // "close", not "exit": by then its error has arrived
    child.once("close", (code) => (ended = code ?? 1));
    return child;
  };
  let child = start();
  for (const end = Date.now() + START_MS; Date.now() < end && !ended; await delay(50)) {
    const socket = await enter();
    if (socket) {
      child.stderr.destroy();
      child.unref();
      return socket;
    }
    // Another process had the data: it's starting too, or was just ending
    if (ended === 0) child = start();
  }
  throw new Error(`${app.name} couldn't start. ${error.trim()}`.trim());
}

function openInBrowser(url: string): void {
  const [command, ...args] =
    process.platform === "darwin" ? ["open", url] : process.platform === "win32" ? ["rundll32", "url.dll,FileProtocolHandler", url] : ["xdg-open", url];
  spawn(command, args, { stdio: "ignore", detached: true })
    .once("error", () => undefined)
    .unref();
}

async function reset(): Promise<void> {
  // The running server erases its own data: from outside, it could go on with what it has open
  for (const end = Date.now() + ANSWER_MS; Date.now() < end; await delay(50)) {
    const running = await dial();
    if ((running && isServerId(dir, await ask(running, "reset"))) || clearData(dir)) return;
  }
  throw noAnswer();
}

async function main(command: string | undefined): Promise<void> {
  if (command !== undefined && !["setup", "reset", "serve"].includes(command)) {
    throw new Error(`Unknown command "${command}". Use setup, reset, or none (for an assistant).`);
  }
  enterFolder(dir);
  if (command === "serve") {
    if (!(await runDaemon(dir))) process.exit(0);
    return;
  }
  if (command === "setup") {
    const url = await ask(await reach(), "setup");
    if (!url) throw new Error("Too many sign-in links were made in the last hour. Try again later.");
    console.log(`Opening ${url}\nIf no page opens, open that address in a browser on this computer. It works for 15 minutes.`);
    openInBrowser(url);
    return;
  }
  if (command === "reset") {
    await reset().catch((err: Error) => {
      throw new Error(`Your PIN and Wilma login may still be on this computer, in ${dir}. ${err.message}`);
    });
    console.log("Done. Your PIN and Wilma login are deleted from this computer.");
    return;
  }
  const socket = await reach();
  socket.write("mcp\n");
  process.stdin.pipe(socket).pipe(process.stdout);
  let done = false;
  process.stdin.once("end", () => (done = true));
  socket.once("close", () => {
    // Not process.exit(): the assistant may still be reading the last answers. Without its input, this ends after them.
    process.exitCode = done ? 0 : 1;
    process.stdin.destroy();
  });
}

main(process.argv[2]).catch((err: unknown) => {
  // Not console.error: the server silences it (./daemon.ts)
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
