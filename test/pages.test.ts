/** Every page a person can meet, walked in order against the real handlers: see pages.ts for what each must be. */
import { AuthenticationError, LoginBlockedError } from "@wilm-ai/wilma-client/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { declined, handleAuthorize } from "../src/authorize.js";
import { Sealer } from "../src/crypto.js";
import type { Env } from "../src/env.js";
import { landing } from "../src/landing.js";
import { choosePinPage } from "../src/local/choose-pin.js";
import { handleSettings } from "../src/settings.js";
import { handleSignInLink } from "../src/signin.js";
import { createSignInLink } from "../src/signin-link.js";
import { handleUpdates, updatesLink } from "../src/updates.js";
import { LIMITS, Vault, type VaultStorage } from "../src/vault.js";
import { logout, tryLogin } from "../src/wilma.js";
import { pageProblems, seePage } from "./pages.js";

vi.mock("../src/wilma.js", async (original) => ({
  ...(await original<typeof import("../src/wilma.js")>()),
  tryLogin: vi.fn(),
  logout: vi.fn(async () => true),
}));

const ORIGIN = "https://wilma.example.workers.dev";
const PIN = "4821";
const HELSINKI = "https://helsinki.inschool.fi";
const LOGIN = { baseUrl: HELSINKI, label: "Helsingin kaupunki", username: "anna.virtanen", password: "pw" };
const OK = { status: "ok", client: { exportSession: () => "{}" } } as never;

function memoryStorage(): VaultStorage {
  const raw = new Map<string, unknown>();
  return {
    get: async <T>(key: string) => raw.get(key) as T | undefined,
    put: async <T>(key: string, value: T) => void raw.set(key, value),
    delete: async (key: string) => raw.delete(key),
    list: async <T>({ prefix }: { prefix: string }) => new Map([...raw].filter(([k]) => k.startsWith(prefix))) as Map<string, T>,
  };
}

interface Asking {
  redirectUri?: string;
  name?: string;
}

function setup(o: Asking & { local?: boolean } = {}) {
  const vault = new Vault(memoryStorage(), { pin: PIN, encryptionKey: "a".repeat(64) });
  const redirectUri = o.redirectUri ?? "https://claude.ai/api/mcp/auth_callback";
  const { host, hostname } = new URL(redirectUri);
  let grants = [
    { id: "g1", clientId: "c1", createdAt: 1_796_300_000, redirectUri: "https://claude.ai/api/mcp/auth_callback" },
    { id: "g2", clientId: "c2", createdAt: 1_797_000_000, redirectUri: "https://chat.example/callback" },
  ];
  const env = {
    OWNER_PIN: PIN,
    TOKEN_ENCRYPTION_KEY: "a".repeat(64),
    VAULT: { idFromName: (n: string) => n, get: () => vault },
    OAUTH_PROVIDER: {
      parseAuthRequest: async () => ({ responseType: "code", clientId: "c1", redirectUri, scope: [], state: "s" }),
      describeConsent: async () => ({ clientName: o.name ?? "Claude", redirectHost: host, redirectIsLoopback: hostname === "localhost" }),
      completeAuthorization: async () => ({ redirectTo: `${redirectUri}?code=c&state=s` }),
      listUserGrants: async () => ({ items: grants }),
      lookupClient: async () => ({ clientName: "My own chat", redirectUris: [] }),
      revokeGrant: async (id: string) => void (grants = grants.filter((g) => g.id !== id)),
    },
    ...(o.local && { LOCAL: { reset: "npx wilma-mcp-app reset", fetchPublic: fetch } }),
  } as unknown as Env;
  return { env, vault };
}

const get = (path: string, cookie = "") => new Request(`${ORIGIN}${path}`, { headers: { Cookie: cookie } });

/** A browser on one sign-in: opens it, then posts forms with its cookie. */
async function browse(handle: (r: Request, env: Env) => Promise<Response>, env: Env, path: string) {
  const first = await handle(get(path), env);
  const cookie = first.headers.get("Set-Cookie")!.split(";")[0]!;
  const tx = /name="tx" value="([^"]+)"/.exec(await first.clone().text())![1]!;
  const send = (fields: Record<string, string>, from = cookie) =>
    handle(new Request(`${ORIGIN}${path.split("?")[0]}`, { method: "POST", headers: { Cookie: from }, body: new URLSearchParams({ tx, ...fields }) }), env);
  return { first, send };
}

/** The same form twice at once: either click may finish first. The one that did, then the other. */
async function clickTwice(send: (fields: Record<string, string>) => Promise<Response>, fields: Record<string, string>): Promise<[Response, Response]> {
  const [a, b] = await Promise.all([send(fields), send(fields)]);
  expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
  return a.ok ? [a, b] : [b, a];
}

const connect = (env: Env) => browse(handleAuthorize, env, "/authorize?response_type=code");
/** One input of a page */
const field = (html: string, id: string) => new RegExp(`<input id="${id}"[^>]*>`).exec(html)![0];
const wrongLogin = () => Promise.reject(new AuthenticationError("Invalid username or password"));
const login = { at: HELSINKI, username: "anna.virtanen", password: "pw" };

beforeEach(() => void vi.mocked(tryLogin).mockReset().mockResolvedValue(OK));

describe("every page", () => {
  it("first visit", async () => {
    const { env } = setup();
    const see = async (path: string, step: string, e = env) => seePage(await landing(get(path), e, "0.4.1"), "First visit", step);
    await see("/", "1 Which assistant");
    expect(await see("/?for=constructor", "1 Which assistant")).toContain("Which assistant");
    for (const [id, name] of [["claude", "Claude"], ["chatgpt", "ChatGPT"], ["muse", "Muse"], ["other", "Another one"]]) {
      expect(await see(`/?for=${id}`, `2 ${name}`)).toContain("data-copy=");
      await see(`/?for=${id}&then=add`, `3 ${name}`);
    }
    const technical = async (change: Partial<Env>, step: string) =>
      seePage(await landing(get("/"), { ...env, ...change }, "0.4.1"), "First visit, not ready", step, { technical: true });
    await technical({ OWNER_PIN: undefined }, "No PIN");
    await technical({ OWNER_PIN: "12" }, "Short PIN");
    await technical({ TOKEN_ENCRYPTION_KEY: "short" }, "Short key");
  });

  it("connect an assistant", async () => {
    const { env } = setup();
    const { first, send } = await connect(env);
    const see = async (res: Response | Promise<Response>, step: string, words?: number) => seePage(await res, "Connect", step, { words });
    expect(await see(first, "1 PIN")).toContain("Let Claude read your Wilma?");
    expect(await see(send({ pin: "0000" }), "1 PIN, wrong")).toContain("Forgot your PIN?");
    await see(declined(), "1 No");
    await see(send({ pin: PIN }), "2 School");
    expect(await see(send({ school: "zzzzzz" }), "2 School, not found")).toContain("No Wilma found");
    await see(send({ school: "lukio" }), "2 School, several found", 60);
    await see(send({ other: "yes" }), "2 School");
    const LOGS_IN = `data-busy="Logging in…"`;
    expect(await see(send({ school: "Helsingin kaupunki" }), "3 Log in")).toContain(LOGS_IN);
    vi.mocked(tryLogin).mockImplementationOnce(wrongLogin);
    const wrong = await see(send({ ...login, password: "typo" }), "3 Log in, wrong");
    expect(wrong).toContain('value="anna.virtanen"');
    expect(wrong).not.toContain("typo");
    vi.mocked(tryLogin).mockRejectedValueOnce(new LoginBlockedError(403));
    expect(await see(send(login), "3 Log in, refused")).not.toContain("aria-invalid=");
    vi.mocked(tryLogin).mockResolvedValueOnce({ status: "code_needed" } as never);
    expect(await see(send(login), "4 Code")).toContain(LOGS_IN);
    vi.mocked(tryLogin).mockImplementationOnce(wrongLogin);
    const wrongCode = await see(send({ code: "123456", setup_key: "" }), "4 Code, wrong");
    expect(field(wrongCode, "code")).toContain("aria-invalid=");
    expect(field(wrongCode, "setup_key")).not.toContain("aria-invalid=");
    expect(await see(send({ code: "123456", setup_key: "" }), "5 Done")).toContain("<h1>Done</h1>");
    const old = await see(send({ code: "123456", setup_key: "" }), "Too late: old page");
    expect(old).toContain("<h1>This page is too old</h1>");
    expect(old).toContain("Go back to your assistant");
  });

  it("connect with the authenticator's setup key", async () => {
    const { send } = await connect(setup().env);
    const see = async (res: Response | Promise<Response>, step: string) => seePage(await res, "Connect", step);
    await send({ pin: PIN });
    await send({ school: "Helsingin kaupunki" });
    vi.mocked(tryLogin).mockResolvedValueOnce({ status: "code_needed" } as never);
    await send(login);
    // Something wrong with the key: its question is open, and the code isn't blamed
    vi.mocked(tryLogin).mockImplementationOnce(wrongLogin);
    for (const [setup_key, step] of [["123", "4 Setup key, not one"], ["JBSWY3DPEHPK3PXP", "4 Setup key, refused"]] as const) {
      const wrongKey = await see(send({ code: "", setup_key }), step);
      expect(field(wrongKey, "setup_key")).toContain("aria-invalid=");
      expect(field(wrongKey, "code")).not.toContain("aria-invalid=");
      expect(wrongKey).toContain('<details class="quiet" open>');
      expect(wrongKey).not.toContain(setup_key);
    }
    expect(await (await send({ code: "", setup_key: "JBSWY3DPEHPK3PXP" })).text()).toContain("<h1>Done</h1>");
  });

  it("connect when something is unusual", async () => {
    const see = async (res: Response | Promise<Response>, step: string) => seePage(await res, "Connect, unusual", step);
    const unknown = await see((await connect(setup({ redirectUri: "https://chat.example/cb", name: "Claude" }).env)).first, "Unknown app");
    expect(unknown).toContain("Let chat.example read your Wilma?");
    expect(unknown).toContain("know this app");
    expect(await see((await connect(setup({ redirectUri: "http://localhost:3118/cb", name: "Claude Code" }).env)).first, "App on this computer")).toContain("Claude Code");

    // A double click on the last step: the browser shows the second answer
    const { env } = setup();
    const { send } = await connect(env);
    await send({ pin: PIN });
    await send({ school: "Helsingin kaupunki" });
    const [, second] = await clickTwice(send, login);
    await see(second, "Clicked twice");

    const locked = await connect(setup().env);
    let last!: Response;
    for (let i = 0; i <= LIMITS.maxFailures; i++) last = await locked.send({ pin: "0000" });
    await see(last, "Too many PINs");

    const tries = await connect(setup().env);
    await tries.send({ pin: PIN });
    await tries.send({ school: "Helsingin kaupunki" });
    vi.mocked(tryLogin).mockImplementation(wrongLogin);
    for (let i = 0; i <= LIMITS.maxAttempts; i++) last = await tries.send(login);
    await see(last, "Too many logins");

    const busy = setup().env;
    for (let i = 0; i <= 20; i++) last = await handleAuthorize(get("/authorize"), busy);
    await see(last, "Too many pages");
    await see((await connect(setup().env)).send({ pin: PIN }, ""), "Another browser");
  });

  it("log in again from the chat's link", async () => {
    const { env, vault } = setup();
    const see = async (res: Response | Promise<Response>, step: string) => seePage(await res, "Link from the chat", step);
    const link = async () => new URL((await createSignInLink(vault, new Sealer("a".repeat(64)), ORIGIN))!);
    const path = ({ pathname, search }: URL) => pathname + search;
    const newcomer = await browse(handleSignInLink, env, path(await link()));
    await see(newcomer.first, "First time: school");
    await vault.saveLogin(LOGIN, "{}", false);
    const again = await link();
    const { first, send } = await browse(handleSignInLink, env, path(again));
    await see(first, "1 PIN");
    const password = await see(send({ pin: PIN }), "2 Password");
    expect(password).toContain("readonly");
    expect(password).toContain(`data-busy="Logging in…"`);
    expect(await see(send(login), "3 Done")).toContain("<h1>Done, you&#39;re logged in</h1>");
    await see(handleSignInLink(new Request(again), env), "Used link");
    // A login was saved after this link was opened: another account needs the PIN, in Settings
    await newcomer.send({ school: "Helsingin kaupunki" });
    await see(newcomer.send({ ...login, username: "someone.else" }), "Another account");
  });

  it("settings", async () => {
    const { env, vault } = setup();
    await vault.saveLogin(LOGIN, "{}", false);
    let cookie = "";
    const see = async (res: Response | Promise<Response>, step: string) => seePage(await res, "Settings", step);
    const open = (query: string) => handleSettings(get(`/settings${query}`, cookie), env, "0.4.1");
    const post = async (fields: Record<string, string>, origin = ORIGIN) => {
      const res = await handleSettings(
        new Request(`${ORIGIN}/settings`, { method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields) }),
        env,
        "0.4.1",
        { wait: async () => {} },
      );
      const set = res.headers.get("Set-Cookie");
      if (set?.includes("wmsettings")) cookie = set.split(";")[0]!;
      return res;
    };
    await see(open(""), "1 PIN");
    await see(post({ action: "pin", pin: "0000" }), "1 PIN, wrong");
    await see(post({ action: "pin", pin: PIN }), "2 List");
    await see(open("?show=assistants"), "Assistants");
    await see(open("?show=assistants&id=g1"), "Assistants: one");
    await see(open("?show=assistants&id=g2"), "Assistants: unknown one");
    expect(await see(post({ action: "disconnect", grant: "g1" }), "Assistants: disconnected")).toContain("Claude is disconnected");
    await post({ action: "disconnect", grant: "g2" });
    await see(open("?show=assistants"), "Assistants: none");
    expect(await see(open("?show=login"), "Wilma login")).toContain(`value="logout" data-busy="Logging out…"`);
    vi.mocked(logout).mockRejectedValueOnce(new Error("Wilma is down"));
    const failed = await post({ action: "logout" });
    expect(failed.status).toBe(400);
    expect(await see(failed, "Wilma login: couldn't log out")).toContain("Log out for now");
    await see(post({ action: "logout" }), "Wilma login: logged out");
    await see(post({ action: "login" }), "Wilma login: again");
    expect(await see(open("?show=delete"), "Wilma login: delete")).toContain(`data-busy="Deleting…"`);
    await see(post({ action: "forget" }), "Wilma login: deleted");
    expect(await see(open("?show=login"), "Wilma login: none")).not.toContain("Delete it");
    expect(await see(open(""), "2 List, no login")).toContain("Not logged in");
    vi.spyOn(vault, "loginUnreadable").mockResolvedValue(true);
    expect(await see(open("?show=login"), "Wilma login: can't be opened")).toContain('href="/settings?show=delete"');
    await see(post({ action: "forget" }, "https://evil.example"), "Sent from elsewhere");
    await see(post({ action: "lock" }), "Closed");
    expect(await see(post({ action: "logout" }), "Timed out")).not.toContain("aria-invalid=");
    expect(vi.mocked(logout)).toHaveBeenCalledTimes(3);
    for (let i = 1; i < LIMITS.maxFailures; i++) await post({ action: "pin", pin: "0000" });
    const locked = await see(post({ action: "pin", pin: "0000" }), "1 PIN, too many");
    expect(locked).toContain("Too many wrong tries.");
    expect(locked).toContain("Forgot your PIN?");
    expect(locked).not.toContain("aria-invalid=");
  });

  it("another account, from Settings", async () => {
    const { env, vault } = setup();
    await vault.saveLogin(LOGIN, "{}", false);
    const see = async (res: Response | Promise<Response>, step: string) => seePage(await res, "Another account", step);
    const post = (fields: Record<string, string>, cookie = "") =>
      handleSettings(new Request(`${ORIGIN}/settings`, { method: "POST", headers: { Origin: ORIGIN, Cookie: cookie }, body: new URLSearchParams(fields) }), env, "0.4.1");
    // Never without the PIN
    expect(await (await post({ action: "login" })).text()).toContain('name="pin"');
    const cookie = (await post({ action: "pin", pin: PIN })).headers.get("Set-Cookie")!.split(";")[0]!;
    const { first, send } = await browse(async (r, e) => (r.method === "POST" ? handleSignInLink(r, e) : post({ action: "login" }, cookie)), env, "/signin");
    await see(first, "1 Log in");
    await see(send({ other: "yes" }), "2 School");
    await see(send({ school: "Espoon kaupunki" }), "3 Log in");
    const other = { at: "https://espoo.inschool.fi", username: "matti", password: "pw-2" };
    const [done, twice] = await clickTwice(send, other);
    expect(await see(done, "4 Done")).toContain("<h1>Done, you&#39;re logged in</h1>");
    expect(await vault.loadLogin()).toMatchObject({ baseUrl: "https://espoo.inschool.fi", username: "matti" });
    // A link from the chat can't switch accounts: start again in Settings
    expect(await see(twice, "Clicked twice")).toContain('href="/settings?show=login"');
    const old = await see(send(other), "Too late: old page");
    expect(old).toContain("<h1>This page is too old</h1>");
    expect(old).toContain('href="/settings?show=login"');
    const tries = await browse(async (r, e) => (r.method === "POST" ? handleSignInLink(r, e) : post({ action: "login" }, cookie)), env, "/signin");
    vi.mocked(tryLogin).mockImplementation(wrongLogin);
    let last!: Response;
    for (let i = 0; i <= LIMITS.maxAttempts; i++) last = await tries.send({ ...other, at: "https://espoo.inschool.fi" });
    expect(last.status).toBe(429);
    expect(await see(last, "Too many logins")).toContain('href="/settings?show=login"');
  });

  it("on the owner's own computer", async () => {
    const { env } = setup({ local: true });
    const see = async (res: Response | Promise<Response>, step: string) => seePage(await res, "On your computer", step);
    const choose = (fields?: Record<string, string>, first = true) =>
      choosePinPage(
        new Request("http://127.0.0.1:4000/signin?t=x", fields && { method: "POST", headers: { Origin: "http://127.0.0.1:4000" }, body: new URLSearchParams(fields) }),
        () => first,
      );
    await see(choose(), "Choose a PIN");
    await see(choose({ "new-pin": "12", again: "12" }), "Choose a PIN, too short");
    await see(choose({ "new-pin": "4821", again: "4812" }), "Choose a PIN, not the same");
    await see(choose({ "new-pin": "4821", again: "4821" }, false), "Choose a PIN, after another one");
    expect(await see(handleSettings(new Request(`${ORIGIN}/settings`, { method: "POST", headers: { Origin: ORIGIN }, body: new URLSearchParams({ action: "pin", pin: "0" }) }), env, "0.4.1"), "Forgot PIN")).toContain("npx wilma-mcp-app reset");
  });

  it("turn on updates by hand", async () => {
    const env = { ...setup().env, UPDATES_OFF: "unknown" };
    const link = (await updatesLink(env, ORIGIN))!;
    await seePage(await handleUpdates(new Request(link), env, "x"), "Updates", "By hand", { technical: true });
  });
});

describe("the check itself", () => {
  it("finds what keeps people or their password manager out", () => {
    const form = (inside: string) => pageProblems(`<h1>Q</h1><form method="post">${inside}</form>`);
    const user = `<input autocomplete="username" aria-hidden="true">`;
    expect(form(`${user}<label for="p">PIN</label><input id="p" type="password" autocomplete="current-password"><button>Go</button>`)).toEqual([]);
    expect(form(`${user}<label for="p">PIN</label><input id="p" type="password" autocomplete="off"><button>Go</button>`)).toHaveLength(1);
    expect(form(`<label for="p">PIN</label><input id="p" type="password" autocomplete="current-password"><button>Go</button>`)).toHaveLength(1);
    expect(form(`${user}<label for="p">PIN</label><input id="p" type="password" autocomplete="current-password"><button>Go</button><button>No</button>`)).toHaveLength(1);
    expect(form(`<input id="q" autocomplete="off">`)).toHaveLength(1);
    expect(pageProblems(`<h1>Set OWNER_PIN</h1>`)).toHaveLength(1);
  });
});
