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
import { clearData, enterFolder, runDaemon, socketPath } from "./daemon.js";

const START_MS = 15_000;

const dir = resolve(process.env[app.dirVariable] ?? join(homedir(), `.${app.name}`));

const dial = () =>
  new Promise<Socket | null>((done) => {
    const socket = connect(socketPath(dir));
    socket.once("connect", () => done(socket)).once("error", () => done(null));
  });

/** What the server says until it ends the connection. */
async function ask(socket: Socket, what: string): Promise<string> {
  let answer = "";
  socket.write(`${what}\n`);
  try {
    for await (const chunk of socket) answer += String(chunk);
  } catch {
    return "";
  }
  return answer;
}

/** A connection to a server that stays; null when there's none, or when it ends for this newer version. */
async function enter(): Promise<Socket | null> {
  const socket = await dial();
  socket?.write(`version ${app.version}\n`);
  const stays = socket && (await new Promise<boolean>((done) => socket.once("data", () => done(true)).once("close", () => done(false))));
  return stays ? socket : null;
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
    // The running server erases its own data: from outside, it could go on with what it has open
    for (;;) {
      const running = await dial();
      if (running ? await ask(running, "reset") : clearData(dir)) break;
      await delay(50);
    }
    console.log("Done. Your PIN and Wilma login are deleted from this computer.");
    return;
  }
  const socket = await reach();
  socket.write("mcp\n");
  process.stdin.pipe(socket).pipe(process.stdout);
  let done = false;
  process.stdin.once("end", () => (done = true));
  socket.once("close", () => process.exit(done ? 0 : 1));
}

main(process.argv[2]).catch((err: unknown) => {
  // Not console.error: the server silences it (./daemon.ts)
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
