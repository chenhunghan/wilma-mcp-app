/**
 * Requests that arrive together, against the real code. The storage here
 * yields between every read and write, as a Durable Object's does at each
 * WebCrypto or network await, so interleavings that serial() must prevent
 * actually happen.
 */
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { AuthenticationError, WilmaClient } from "@wilm-ai/wilma-client/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { day } from "../e2e/support/fake-school.js";
import { FakeWilma, type FakeAccount } from "../e2e/support/fake-wilma.js";
import { reportAbsenceWith } from "../src/absence.js";
import { handleAuthorize } from "../src/authorize.js";
import { answerInvitationWith } from "../src/booking.js";
import { duringCall } from "../src/call.js";
import { Sealer } from "../src/crypto.js";
import type { Env } from "../src/env.js";
import { applyLeaveWith, forChild } from "../src/leave.js";
import { sendMessageWith, sendReplyWith } from "../src/messaging.js";
import { createServer } from "../src/server.js";
import { handleSignInLink } from "../src/signin.js";
import { createSignInLink } from "../src/signin-link.js";
import { CODE_MS, totpCode } from "../src/totp.js";
import { workersTransport } from "../src/transport.js";
import { LIMITS, Vault, type VaultStorage } from "../src/vault.js";
import type { WilmaAccess } from "../src/vendor/wilmai/agent-data.js";
import { json } from "../src/vendor/wilmai/mcp-tools.js";
import { sessionKeyV2 } from "../src/vendor/wilmai/session-keys.js";
import { logout, toolAccount, tryLogin, withAccess } from "../src/wilma.js";
import { sendOnce, writeError } from "../src/writes.js";

vi.mock("../src/wilma.js", async (original) => ({
  ...(await original<typeof import("../src/wilma.js")>()),
  tryLogin: vi.fn(),
}));

const KEY = "e".repeat(64);
const PIN = "4821";
const ORIGIN = "https://wilma.example.workers.dev";
const LOGIN = { baseUrl: "https://helsinki.inschool.fi", label: "Helsingin kaupunki", username: "parent", password: "pw-1" };

function memoryStorage(): VaultStorage {
  const raw = new Map<string, unknown>();
  const tick = () => new Promise((r) => setTimeout(r, 0));
  return {
    get: async <T>(key: string) => (await tick(), raw.get(key) as T | undefined),
    put: async <T>(key: string, value: T) => void (await tick(), raw.set(key, value)),
    delete: async (key: string) => (await tick(), raw.delete(key)),
    list: async <T>({ prefix }: { prefix: string }) => (await tick(), new Map([...raw].filter(([k]) => k.startsWith(prefix))) as Map<string, T>),
  };
}

function setup() {
  const storage = memoryStorage();
  const vault = new Vault(storage, { pin: PIN, encryptionKey: KEY });
  const completeAuthorization = vi.fn(async () => {
    await new Promise((r) => setTimeout(r, 5));
    return { redirectTo: "https://claude.ai/api/mcp/auth_callback?code=c&state=s" };
  });
  const env = {
    OWNER_PIN: PIN,
    TOKEN_ENCRYPTION_KEY: KEY,
    WILMA_ALLOWED_COLOS: "",
    VAULT: { idFromName: (n: string) => n, get: () => vault },
    OAUTH_PROVIDER: {
      parseAuthRequest: async () => ({
        responseType: "code",
        clientId: "c1",
        redirectUri: "https://claude.ai/api/mcp/auth_callback",
        scope: [],
        state: "s",
      }),
      describeConsent: async () => ({ clientName: "Claude", redirectHost: "claude.ai", redirectIsLoopback: false }),
      completeAuthorization,
    },
  } as unknown as Env;
  return { env, vault, storage, completeAuthorization };
}

/** Opens a sign-in page as a new browser would: its form's id and its binding cookie. */
async function open(response: Response) {
  const cookie = response.headers.get("Set-Cookie")!.split(";")[0];
  const tx = /name="tx" value="([^"]+)"/.exec(await response.text())![1];
  return { cookie, tx };
}

function post(path: string, page: { cookie: string; tx: string }, fields: Record<string, string>) {
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { Cookie: page.cookie, "CF-Connecting-IP": "203.0.113.7" },
    body: new URLSearchParams({ tx: page.tx, ...fields }),
  });
}

const HELSINKI = "https://helsinki.inschool.fi";
const ESPOO = "https://espoo.inschool.fi";
const SCHOOL = { school: "Helsingin kaupunki" };
const WILMA = { at: HELSINKI, username: "parent", password: "pw-1" };
const OK = { status: "ok", client: { exportSession: () => "{}" } } as never;
const CODE_NEEDED = { status: "code_needed" } as never;
const wrongPassword = () => Promise.reject(new AuthenticationError("Invalid username or password"));

/** Wilma's answer to the next login, given only when the test says so. */
function holdLogin() {
  let arrive!: () => void;
  let answer!: (result: Promise<never>) => void;
  const arrived = new Promise<void>((r) => (arrive = r));
  const held = new Promise<never>((r) => (answer = r));
  vi.mocked(tryLogin).mockImplementationOnce(() => (arrive(), held));
  return { arrived, answer: (result: never | Promise<never>) => answer(Promise.resolve(result)) };
}

/** An /authorize sign-in at its Wilma step: the PIN given, no login saved. */
async function atWilmaStep(env: Env) {
  const page = await open(await handleAuthorize(new Request(`${ORIGIN}/authorize?response_type=code`), env));
  await handleAuthorize(post("/authorize", page, { pin: PIN }), env);
  await handleAuthorize(post("/authorize", page, SCHOOL), env);
  return page;
}

/** A sign-in link opened as a new browser would, with no login saved, at its Wilma step. */
async function linkAtWilmaStep(link: string, env: Env) {
  const page = await open(await handleSignInLink(new Request(link), env));
  await handleSignInLink(post("/signin", page, SCHOOL), env);
  return page;
}

/** The vault with a fake Wilma behind fetch(). Tool calls share a client per account, so each test has accounts of its own. */
function atWilma(...accounts: FakeAccount[]) {
  const wilma = new FakeWilma(accounts);
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => wilma.fetch(new Request(url, init)));
  return { ...setup(), wilma, hold: wilma.hold };
}

/** The owner's sign-in page logs in to Wilma and saves the login. The session it saved. */
async function signIn(vault: Vault, { username, password }: FakeAccount): Promise<string> {
  const login = { baseUrl: HELSINKI, username, password };
  const session = (await WilmaClient.login(login, undefined, { transport: workersTransport(new Set()) })).exportSession();
  await vault.saveLogin(login, session, false);
  return session;
}
const savedSession = (vault: Vault, { username }: FakeAccount) => vault.loadSession(sessionKeyV2(HELSINKI, username));
const homework = async (access: WilmaAccess) => json(await access.homework({ student: "Aino" }));

afterEach(() => vi.unstubAllGlobals());
beforeEach(() => {
  vi.mocked(tryLogin).mockReset();
  vi.mocked(tryLogin).mockImplementation(async () => {
    await new Promise((r) => setTimeout(r, 20));
    return { status: "ok", client: { exportSession: () => "{}" } } as never;
  });
});

describe("one sign-in link", () => {
  it("is used up once when two of its sign-ins save together", async () => {
    const { vault } = setup();
    const { nonce } = (await vault.issueLinkNonce())!;
    const signIns = ["a", "b"];
    for (const id of signIns) await vault.putSignIn(id, { kind: "signin", browser: "b", stage: "wilma", linkNonce: nonce });
    const saved = await Promise.all(signIns.map((id) => vault.saveLoginFor(id, { ...LOGIN, username: id }, "{}", false, nonce)));
    expect(saved).toEqual([true, false]);
    expect(await vault.loadLogin()).toMatchObject({ username: "a" });
  });

  it("completes one sign-in when it was opened twice and both are sent together", async () => {
    const { env, vault } = setup();
    const link = (await createSignInLink(vault, new Sealer(KEY), ORIGIN))!;
    const [a, b] = [await linkAtWilmaStep(link, env), await linkAtWilmaStep(link, env)];
    const save = vi.spyOn(vault, "saveLoginFor");
    const answers = await Promise.all([a, b].map((page) => handleSignInLink(post("/signin", page, WILMA), env)));
    expect((await Promise.all(save.mock.results.map((r) => r.value))).filter(Boolean)).toHaveLength(1);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 410]);
  });
});

describe("a sign-in link opened before the first login, when the owner has logged in another way since", () => {
  const OTHER = { ...WILMA, username: "someone-else" };
  async function early() {
    const { env, vault } = setup();
    const page = await linkAtWilmaStep((await createSignInLink(vault, new Sealer(KEY), ORIGIN))!, env);
    const send = (fields: Record<string, string>) => handleSignInLink(post("/signin", page, fields), env);
    return { vault, send, ownerLogsIn: () => vault.saveLogin(LOGIN, "{}", false) };
  }

  it("doesn't replace the login from the code step", async () => {
    const { vault, send, ownerLogsIn } = await early();
    vi.mocked(tryLogin).mockImplementationOnce(async () => CODE_NEEDED);
    await send(OTHER);
    await ownerLogsIn();
    expect((await send({ code: "123456", setup_key: "" })).status).toBe(410);
    expect(await vault.loadLogin()).toMatchObject({ username: LOGIN.username });
  });

  it("doesn't replace the login saved while Wilma checked the password", async () => {
    const { vault, send, ownerLogsIn } = await early();
    const wilma = holdLogin();
    const late = send(OTHER);
    await wilma.arrived;
    await ownerLogsIn();
    wilma.answer(OK);
    expect((await late).status).toBe(410);
    expect(await vault.loadLogin()).toMatchObject({ username: LOGIN.username });
  });

  it("tries no password of the saved account", async () => {
    const { send, ownerLogsIn } = await early();
    await ownerLogsIn();
    expect((await send({ ...WILMA, password: "a guess" })).status).toBe(410);
    expect(tryLogin).not.toHaveBeenCalled();
  });
});

describe("a Wilma login over the limit", () => {
  /** Four wrong passwords, then the fifth login still waiting for Wilma. */
  async function fifthLogin(send: (fields: Record<string, string>) => Promise<Response>) {
    for (let i = 1; i < LIMITS.maxAttempts; i++) {
      vi.mocked(tryLogin).mockImplementationOnce(wrongPassword);
      await send({ ...WILMA, password: `wrong-${i}` });
    }
    const wilma = holdLogin();
    const fifth = send(WILMA);
    await wilma.arrived;
    return { wilma, fifth };
  }

  it("doesn't take the link from the login still running", async () => {
    const { env, vault } = setup();
    const link = (await createSignInLink(vault, new Sealer(KEY), ORIGIN))!;
    const page = await linkAtWilmaStep(link, env);
    const send = (fields: Record<string, string>) => handleSignInLink(post("/signin", page, fields), env);
    const { wilma, fifth } = await fifthLogin(send);
    expect((await send(WILMA)).status).toBe(429);
    wilma.answer(OK);
    expect((await fifth).status).toBe(200);
    expect(await vault.loadLogin()).toMatchObject({ password: WILMA.password });
    expect(tryLogin).toHaveBeenCalledTimes(LIMITS.maxAttempts);
  });

  it("doesn't end an app's sign-in while its login runs", async () => {
    const { env, completeAuthorization } = setup();
    const page = await atWilmaStep(env);
    const send = (fields: Record<string, string>) => handleAuthorize(post("/authorize", page, fields), env);
    const { wilma, fifth } = await fifthLogin(send);
    expect((await send(WILMA)).status).toBe(429);
    wilma.answer(OK);
    expect((await fifth).status).toBe(200);
    expect(completeAuthorization).toHaveBeenCalledTimes(1);
  });

  it("is refused in every tab that opens the link, not only where the five were made", async () => {
    const { env, vault } = setup();
    const link = (await createSignInLink(vault, new Sealer(KEY), ORIGIN))!;
    vi.mocked(tryLogin).mockImplementation(wrongPassword);
    const statuses: number[] = [];
    for (let i = 0; i <= LIMITS.maxAttempts; i++) {
      const page = await linkAtWilmaStep(link, env);
      statuses.push((await handleSignInLink(post("/signin", page, WILMA), env)).status);
    }
    expect(statuses).toEqual([400, 400, 400, 400, 400, 429]);
    expect(tryLogin).toHaveBeenCalledTimes(LIMITS.maxAttempts);
  });
});

describe("a double click on a link's Wilma step", () => {
  it("saves the login even when the click that lost the link answers first", async () => {
    const { env, vault } = setup();
    const link = (await createSignInLink(vault, new Sealer(KEY), ORIGIN))!;
    const page = await linkAtWilmaStep(link, env);
    // The winner's save takes longer to reach the vault than everything the other click does
    const save = vault.saveLoginFor.bind(vault);
    vi.spyOn(vault, "saveLoginFor").mockImplementation(async (...args) => {
      await new Promise((r) => setTimeout(r, 50));
      return save(...args);
    });
    const click = () => handleSignInLink(post("/signin", page, WILMA), env);
    const answers = await Promise.all([click(), click()]);
    expect(await vault.loadLogin()).toMatchObject({ password: WILMA.password });
    expect(answers.map((r) => r.status).sort()).toEqual([200, 410]);
  });
});

describe("a sign-in that moved on while Wilma answered", () => {
  it("keeps the code step and its password when a wrong password is answered late", async () => {
    const { env, vault } = setup();
    const page = await atWilmaStep(env);
    const send = (fields: Record<string, string>) => handleAuthorize(post("/authorize", page, fields), env);
    const wilma = holdLogin();
    const late = send({ ...WILMA, password: "wrong" });
    await wilma.arrived;
    vi.mocked(tryLogin).mockImplementationOnce(async () => CODE_NEEDED);
    expect(await (await send(WILMA)).text()).toContain('name="code"');
    wilma.answer(wrongPassword());
    // The late answer shows the step the sign-in is at, not the one it left
    const shown = await late;
    expect(await shown.text()).toContain('name="code"');
    expect(shown.status).toBe(200);
    expect(await vault.getSignIn(page.tx)).toMatchObject({ stage: "mfa", password: WILMA.password });
    expect((await send({ code: "123456", setup_key: "" })).status).toBe(200);
    expect(vi.mocked(tryLogin).mock.lastCall![1]).toMatchObject({ password: WILMA.password });
  });

  it("keeps the first of two logins that both reach the code step", async () => {
    const { env, vault } = setup();
    const page = await atWilmaStep(env);
    const send = (fields: Record<string, string>) => handleAuthorize(post("/authorize", page, fields), env);
    const wilma = holdLogin();
    const slow = send({ ...WILMA, password: "slow" });
    await wilma.arrived;
    vi.mocked(tryLogin).mockImplementationOnce(async () => CODE_NEEDED);
    await send({ ...WILMA, password: "first" });
    wilma.answer(CODE_NEEDED);
    expect(await (await slow).text()).toContain('name="code"');
    expect((await vault.getSignIn(page.tx))?.password).toBe("first");
  });

  it("isn't taken back to the PIN by a wrong one answered after the right one", async () => {
    const { env, vault } = setup();
    const page = await open(await handleAuthorize(new Request(`${ORIGIN}/authorize?response_type=code`), env));
    const send = (fields: Record<string, string>) => handleAuthorize(post("/authorize", page, fields), env);
    const check = vault.checkPin.bind(vault);
    vi.spyOn(vault, "checkPin").mockImplementation(async (pin, client) => {
      // Sent and answered while the wrong one, loaded at the PIN step, waits for its check
      if (pin !== PIN) await send({ pin: PIN });
      return check(pin, client);
    });
    const late = await send({ pin: "0000" });
    expect((await vault.getSignIn(page.tx))?.stage).toBe("school");
    expect(await late.text()).toContain('name="school"');
  });

  it("says it ended, not that the password was wrong, when an earlier click finished it", async () => {
    const { env } = setup();
    const page = await atWilmaStep(env);
    const send = (fields: Record<string, string>) => handleAuthorize(post("/authorize", page, fields), env);
    const wilma = holdLogin();
    const late = send({ ...WILMA, password: "wrong" });
    await wilma.arrived;
    expect((await send(WILMA)).status).toBe(200);
    wilma.answer(wrongPassword());
    const shown = await late;
    const html = await shown.text();
    expect(html).not.toContain("<form");
    expect(html).toContain("connect again");
    expect(shown.status).toBe(409);
  });

  it("tells both clicks on Log in that the password was wrong", async () => {
    const { env } = setup();
    const page = await atWilmaStep(env);
    vi.mocked(tryLogin).mockImplementation(wrongPassword);
    const click = () => handleAuthorize(post("/authorize", page, { ...WILMA, password: "wrong" }), env);
    for (const answer of await Promise.all([click(), click()])) {
      expect(await answer.text()).toContain("Wilma didn&#39;t accept that.");
    }
  });

  it("sends a password only to the school it was typed for", async () => {
    const { env } = setup();
    const page = await atWilmaStep(env);
    const send = (fields: Record<string, string>) => handleAuthorize(post("/authorize", page, fields), env);
    // Another tab goes back and picks Espoo; this one still shows Helsinki's login
    await send({ other: "yes" });
    await send({ school: "Espoon kaupunki" });
    const stale = await send(WILMA);
    expect(tryLogin).not.toHaveBeenCalled();
    expect(stale.status).toBe(200);
    expect(await stale.text()).toContain(`name="at" value="${ESPOO}"`);
    await send({ ...WILMA, at: ESPOO });
    expect(vi.mocked(tryLogin).mock.lastCall![1]).toMatchObject({ baseUrl: ESPOO });
  });

  it.each([
    ["asks for the code", () => CODE_NEEDED],
    ["refuses the password", wrongPassword],
  ])("keeps the school picked meanwhile when the one before %s late", async (_, answer) => {
    const { env, vault } = setup();
    const page = await atWilmaStep(env);
    const send = (fields: Record<string, string>) => handleAuthorize(post("/authorize", page, fields), env);
    const wilma = holdLogin();
    const late = send(WILMA);
    await wilma.arrived;
    await send({ other: "yes" });
    await send({ school: "Espoon kaupunki" });
    wilma.answer(answer());
    // It shows Espoo's login, without an error about Helsinki's
    const shown = await late;
    expect(shown.status).toBe(200);
    expect(await shown.text()).toContain(`name="at" value="${ESPOO}"`);
    const saved = await vault.getSignIn(page.tx);
    expect(saved).toMatchObject({ stage: "wilma", school: { url: ESPOO } });
    expect(saved).not.toHaveProperty("password");
  });

  it("goes back to the search from the login, but not from the code step", async () => {
    const { env, vault } = setup();
    const page = await atWilmaStep(env);
    const send = (fields: Record<string, string>) => handleAuthorize(post("/authorize", page, fields), env);
    expect(await (await send({ other: "yes" })).text()).toContain('name="school"');
    expect((await vault.getSignIn(page.tx))?.school).toBeUndefined();
    await send(SCHOOL);
    vi.mocked(tryLogin).mockImplementationOnce(async () => CODE_NEEDED);
    await send(WILMA);
    expect(await (await send({ other: "yes" })).text()).toContain('name="code"');
    expect(await vault.getSignIn(page.tx)).toMatchObject({ stage: "mfa", password: WILMA.password });
  });

  it("picks only from the schools it found last", async () => {
    const { env, vault } = setup();
    const page = await open(await handleAuthorize(new Request(`${ORIGIN}/authorize?response_type=code`), env));
    const send = (fields: Record<string, string>) => handleAuthorize(post("/authorize", page, fields), env);
    await send({ pin: PIN });
    const choices = [
      { url: HELSINKI, name: "Helsingin kaupunki" },
      { url: ESPOO, name: "Espoon kaupunki" },
    ];
    await vault.updateSignIn(page.tx, { ...(await vault.getSignIn(page.tx))!, choices }, { stage: "school" });
    expect(await (await send({ choice: "https://evil.example" })).text()).toContain("Which one is it?");
    expect(await (await send({ choice: ESPOO })).text()).toContain(`name="at" value="${ESPOO}"`);
    expect(tryLogin).not.toHaveBeenCalled();
  });

  it("spends no login on a form from an earlier step, sent again", async () => {
    const { env } = setup();
    const page = await atWilmaStep(env);
    const send = (fields: Record<string, string>) => handleAuthorize(post("/authorize", page, fields), env);
    // The PIN's form at the Wilma step, and the Wilma form at the code step: the step it's at, no error
    const again = await send({ pin: PIN });
    expect(again.status).toBe(200);
    expect(await again.text()).toContain('name="password"');
    vi.mocked(tryLogin).mockImplementationOnce(async () => CODE_NEEDED);
    await send(WILMA);
    const code = await send(WILMA);
    expect(code.status).toBe(200);
    expect(await code.text()).toContain('name="code"');
    expect(tryLogin).toHaveBeenCalledTimes(1);
  });
});

describe("one sign-in on /authorize", () => {
  it("connects the app once when the PIN form is sent twice", async () => {
    const { env, vault, completeAuthorization } = setup();
    await vault.saveLogin(LOGIN, "{}", false);
    const page = await open(await handleAuthorize(new Request(`${ORIGIN}/authorize?response_type=code`), env));
    const answers = await Promise.all([
      handleAuthorize(post("/authorize", page, { pin: PIN }), env),
      handleAuthorize(post("/authorize", page, { pin: PIN }), env),
    ]);
    expect(completeAuthorization).toHaveBeenCalledTimes(1);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 400]);
  });

  it("tells the click on Log in that came too late, which the browser may show, how to go on", async () => {
    const { env, completeAuthorization } = setup();
    const page = await atWilmaStep(env);
    // Either of the two can finish first
    const [done, late] = (await Promise.all([1, 2].map(() => handleAuthorize(post("/authorize", page, WILMA), env)))).sort((a, b) => a.status - b.status);
    expect(completeAuthorization).toHaveBeenCalledTimes(1);
    expect([done.status, late.status]).toEqual([200, 409]);
    expect(await late.text()).toContain("connect again if it isn");
  });
});

describe("a finished sign-in stays finished", () => {
  it("isn't written back by a wrong PIN sent with the right one, and can't finish twice", async () => {
    const { env, vault, completeAuthorization } = setup();
    await vault.saveLogin(LOGIN, "{}", false);
    const page = await open(await handleAuthorize(new Request(`${ORIGIN}/authorize?response_type=code`), env));
    await Promise.all([
      handleAuthorize(post("/authorize", page, { pin: PIN }), env),
      handleAuthorize(post("/authorize", page, { pin: "0000" }), env),
    ]);
    const third = await handleAuthorize(post("/authorize", page, { pin: PIN }), env);
    expect(completeAuthorization).toHaveBeenCalledTimes(1);
    expect(third.status).toBe(400);
  });
});

describe("Forget", () => {
  it("wins over a sign-in that was logging in to Wilma when Forget was pressed", async () => {
    const { env, vault, completeAuthorization } = setup();
    const page = await atWilmaStep(env);
    vi.mocked(tryLogin).mockImplementationOnce(async () => {
      // The owner presses Forget in Settings while Wilma answers this login
      await vault.forgetLogin();
      return { status: "ok", client: { exportSession: () => "{}" } } as never;
    });
    await handleAuthorize(post("/authorize", page, WILMA), env);
    expect(await vault.loadLogin()).toBeNull();
    expect(completeAuthorization).not.toHaveBeenCalled();
  });

  it("isn't undone by a tool call saving its Wilma session afterwards", async () => {
    const { vault, storage } = setup();
    await vault.saveLogin(LOGIN, "{}", false);
    await vault.forgetLogin();
    await vault.saveSession(sessionKeyV2(LOGIN.baseUrl, LOGIN.username), '{"cookies":["from a tool call in flight"]}');
    expect(await storage.get("session")).toBeUndefined();
  });
});

describe("another Wilma account saved while a tool call uses the old one", () => {
  it("keeps the new account's session when the call's own login comes in late", async () => {
    const [liisa, matti] = [{ username: "liisa-1", password: "pw-l" }, { username: "matti-1", password: "pw-m" }];
    const { env, vault, wilma, hold } = atWilma(liisa, matti);
    await signIn(vault, liisa);
    wilma.endSessions();
    const login = hold("POST /login");
    const call = withAccess(env, ORIGIN, homework);
    await login.arrived;
    const session = await signIn(vault, matti);
    login.go();
    expect((await call).isError).toBeFalsy();
    expect(wilma.accepted.at(-1)?.username).toBe(liisa.username);
    expect(await savedSession(vault, matti)).toBe(session);
  });

  it("saves the late login's session when the owner logged in to the same account again", async () => {
    const parent = { username: "parent-1", password: "pw-1" };
    const { env, vault, wilma, hold } = atWilma(parent);
    await signIn(vault, parent);
    wilma.endSessions();
    const login = hold("POST /login");
    const call = withAccess(env, ORIGIN, homework);
    await login.arrived;
    await signIn(vault, parent);
    login.go();
    expect((await call).isError).toBeFalsy();
    // The call's login ended the one the owner had just made
    expect(await savedSession(vault, parent)).toContain(`"${wilma.live[0]}"`);
  });

  it("lets the call go on only as the account it started with", async () => {
    const [liisa, matti] = [{ username: "liisa-2", password: "pw-l" }, { username: "matti-2", password: "pw-m" }];
    const { env, vault, wilma, hold } = atWilma(liisa, matti);
    await signIn(vault, liisa);
    wilma.endSessions();
    const firstRead = hold("GET /api/v1/accounts/me/roles");
    const call = withAccess(env, ORIGIN, homework);
    await firstRead.arrived;
    await signIn(vault, matti);
    const [mattis] = wilma.live;
    wilma.requests.length = 0;
    firstRead.go();
    expect((await call).isError).toBeFalsy();
    expect(wilma.requests.filter((r) => r.headers.cookie?.includes(mattis))).toEqual([]);
  });

  it("keeps the new account's session when the old one's logout ends late", async () => {
    const [liisa, matti] = [{ username: "liisa-3", password: "pw-l" }, { username: "matti-3", password: "pw-m" }];
    const { env, vault, hold } = atWilma(liisa, matti);
    await signIn(vault, liisa);
    const ending = hold("POST /logout");
    const out = logout(env);
    await ending.arrived;
    const session = await signIn(vault, matti);
    ending.go();
    expect(await out).toBe(true);
    expect(await savedSession(vault, matti)).toBe(session);
  });
});

describe("a logout from Wilma while a tool call runs", () => {
  it("doesn't count as Wilma refusing the login", async () => {
    const parent = { username: "parent-2", password: "pw-1" };
    const { env, vault, hold } = atWilma(parent);
    await signIn(vault, parent);
    const firstRead = hold("GET /api/v1/accounts/me/roles");
    const call = withAccess(env, ORIGIN, homework);
    await firstRead.arrived;
    expect(await logout(env)).toBe(true);
    firstRead.go();
    const answer = JSON.stringify(await call);
    expect(answer).toContain("logged out of Wilma while this was running");
    expect(answer).not.toContain("/signin?t=");
    // The login stays saved, and the next call logs in with it
    expect(await vault.loginRejected(await vault.loginVersion())).toBe(false);
    expect((await withAccess(env, ORIGIN, homework)).isError).toBeFalsy();
  });

  it("still says that a send may have gone through, when it was being confirmed", async () => {
    const parent = { username: "parent-3", password: "pw-1" };
    const { env, vault } = atWilma(parent);
    await signIn(vault, parent);
    const result = await withAccess(env, ORIGIN, async (access) => {
      await homework(access);
      try {
        return await sendOnce(async () => {
          await logout(env);
          return homework(access);
        });
      } catch (err) {
        const answer = writeError(err, "the report", "Check Wilma.");
        if (answer) return answer;
        throw err;
      }
    });
    expect(await vault.loginRejected(await vault.loginVersion())).toBe(false);
    const text = (result.content as { text: string }[])[0].text;
    expect(text).toMatch(/may have gone through: don't send it again. Check Wilma\.$/);
  });
});

describe("the saved login and its version", () => {
  it("doesn't flag a new login rejected for the old password's failure", async () => {
    const { env, vault } = setup();
    await vault.saveLogin(LOGIN, "{}", false);
    // The owner saves a new password just after a tool call read the old login.
    // Two reads (login, then version) let the save land between them; one read
    // can only see it before or after.
    const v = vault as unknown as Record<string, (() => Promise<unknown>) | undefined>;
    const newPassword = () => vault.saveLogin({ ...LOGIN, password: "pw-2" }, "{}", false);
    let saved = false;
    const loginVersion = v.loginVersion!.bind(vault);
    v.loginVersion = async () => {
      if (!saved) (saved = true), await newPassword();
      return loginVersion();
    };
    const together = v.loginWithVersion?.bind(vault);
    if (together) {
      v.loginWithVersion = async () => {
        const read = await together();
        if (!saved) (saved = true), await newPassword();
        return read;
      };
    }
    await withAccess(env, ORIGIN, async () => {
      throw new AuthenticationError("Invalid username or password");
    });
    expect(await vault.loginRejected(await vault.loginVersion())).toBe(false);
  });
});

describe("a login refused while a send is confirmed", () => {
  it("records the refusal and still says the send may have gone through", async () => {
    const { env, vault } = setup();
    await vault.saveLogin(LOGIN, "{}", false);
    const result = await withAccess(env, ORIGIN, async () => {
      try {
        await sendOnce(async () => {
          throw new AuthenticationError("Invalid username or password");
        });
        throw new Error("unreachable");
      } catch (err) {
        const answer = writeError(err, "the report", "Check Wilma.");
        if (answer) return answer;
        throw err;
      }
    });
    expect(await vault.loginRejected(await vault.loginVersion())).toBe(true);
    const text = (result.content as { text: string }[])[0].text;
    expect(text).toMatch(/may have gone through: don't send it again. Check Wilma\..*refused the saved login/);
    expect(text).not.toMatch(/try again/i);
  });
});

describe("a call given up before its form was sent", () => {
  it.each(Object.keys(FORMS))("doesn't send %s, whatever Wilma was asked for at that moment", async (form) => {
    /** The assistant gives the call up while Wilma answers its nth request. */
    async function givenUpAt(nth: number) {
      const parent = { username: `${form} ${nth}`, password: "pw-1" };
      const { env, vault, wilma } = atWilma(parent);
      await signIn(vault, parent);
      const before = wilma.requests.length;
      const givingUp = new AbortController();
      vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
        const answer = wilma.fetch(new Request(url, init));
        if (wilma.requests.length === before + nth) givingUp.abort();
        return answer;
      });
      const { content } = await duringCall(givingUp.signal, () => withAccess(env, ORIGIN, FORMS[form]));
      return { answer: (content as { text: string }[])[0].text, sent: wilma.school.sent.length, methods: wilma.requests.slice(before).map((r) => r.method) };
    }
    const reads = (await givenUpAt(0)).methods.indexOf("POST");
    expect(reads).toBeGreaterThan(0);
    for (let nth = 1; nth <= reads; nth++) {
      const { answer, sent } = await givenUpAt(nth);
      expect(sent, `given up at request ${nth} of ${reads}`).toBe(0);
      expect(answer).toContain("Nothing was sent to Wilma");
    }
    // Too late: Wilma has it
    expect(await givenUpAt(reads + 1)).toMatchObject({ sent: 1, answer: expect.stringContaining('"done":true') });
  });
});

describe("a password that Wilma gives no yes or no to", () => {
  /** A login to a Wilma whose answers to the password the test decides. `warm`: this place has logged in before, so its client has the password. */
  async function failing(username: string, warm: boolean) {
    const parent = { username, password: "pw-1" };
    const at = { ...atWilma(parent), tried: 0, answer: undefined as (() => Response) | undefined };
    await signIn(at.vault, parent);
    at.wilma.endSessions();
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (init.method !== "POST" || !url.endsWith("/login")) return at.wilma.fetch(new Request(url, init));
      at.tried++;
      return at.answer?.() ?? at.wilma.fetch(new Request(url, init));
    });
    if (warm) {
      expect((await withAccess(at.env, ORIGIN, homework)).isError).toBeFalsy();
      at.wilma.endSessions();
      at.tried = 0;
    }
    return { ...at, state: at, ask: async () => JSON.stringify(await withAccess(at.env, ORIGIN, homework)) };
  }
  const page = (status: number) => () => new Response("<html>Huoltokatko</html>", { status });
  const lost = () => {
    throw new TypeError("fetch failed");
  };
  afterEach(() => vi.useRealTimers());

  it.each([
    ["429", page(429), LIMITS.loginPauseMs, "in 10 minutes"],
    ["503", page(503), LIMITS.toolLoginMs, "in 30 seconds"],
    ["a lost connection", lost, LIMITS.toolLoginMs, "in 30 seconds"],
  ])("is sent once by three calls in a row, and again after a while: %s", async (kind, answer, pause, says) => {
    for (const warm of [false, true]) {
      vi.useFakeTimers({ toFake: ["Date"] });
      const { state, vault, ask } = await failing(`unclear ${kind} ${warm}`, warm);
      state.answer = answer;
      expect(await ask()).toContain(`try it again ${says}`);
      for (let call = 0; call < 2; call++) expect(await ask()).toContain("Don't retry before");
      expect(state.tried, warm ? "a client that has the password" : "a new client").toBe(1);
      expect(await vault.loginRejected(await vault.loginVersion())).toBe(false);
      state.answer = undefined;
      vi.setSystemTime(Date.now() + pause);
      expect(await ask()).toContain("teht.");
      expect(state.tried).toBe(2);
    }
  });

  it("isn't sent by a call that comes while the pause is being saved", async () => {
    const { state, vault, ask } = await failing("pause being saved", false);
    state.answer = page(429);
    const pause = vault.pauseToolLogins.bind(vault);
    let between: Promise<string> | undefined;
    vi.spyOn(vault, "pauseToolLogins").mockImplementationOnce(async (...args) => {
      await (between = ask());
      return pause(...args);
    });
    await ask();
    expect(await between).toContain("Another request is logging in");
    expect(state.tried).toBe(1);
  });

  it("isn't asked for after a 503 on an ordinary page: the session goes on", async () => {
    const parent = { username: "ordinary", password: "pw-1" };
    const { env, vault, wilma } = atWilma(parent);
    await signIn(vault, parent);
    const ask = () => withAccess(env, ORIGIN, homework);
    expect((await ask()).isError).toBeFalsy();
    const loads = vi.spyOn(vault, "loadSession");
    const tried = wilma.passwordsTried;
    vi.stubGlobal("fetch", async () => page(503)());
    expect((await ask()).isError).toBe(true);
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => wilma.fetch(new Request(url, init)));
    expect((await ask()).isError).toBeFalsy();
    expect(wilma.passwordsTried).toBe(tried);
    expect(loads, "the same client").not.toHaveBeenCalled();
  });
});

const student = "Aino";
const LEAVE = "an application for leave";
const APPLICATION = { student, form: "Exemption from schoolwork", from: day(20), to: day(21), reason: "Matka", guardian: "Liisa Virtanen" };
/** Each test sends its own first one */
const NO_NOTES = { claimLeave: async () => ({ ok: true as const, at: "" }), settleLeave: async () => undefined };
/** Every tool call that changes something in Wilma */
const FORMS: Record<string, (access: WilmaAccess) => ReturnType<typeof sendMessageWith>> = {
  "a message": (a) => sendMessageWith(a, { student, to: ["r_teacher=456"], recipients: ["Korhonen Sari (KOR)"], subject: "Hammaslääkäri", text: "Aino tulee klo 10." }),
  "an answer": (a) => sendReplyWith(a, { student, message_id: 602, mode: "private", text: "Selvä" }),
  "a sign-up": (a) => answerInvitationWith(a, { student, message_id: 603, action: "apply", slot_id: "31", start: `${day(10)} 14:00` }),
  "a refusal": (a) => answerInvitationWith(a, { student, message_id: 603, action: "decline" }),
  [LEAVE]: (a) => applyLeaveWith(a, NO_NOTES, APPLICATION, { child: "Aino", login: 0 }),
  "an absence report": (a) => reportAbsenceWith(a, { student, date: day(0), reason: "83" }),
};

describe("Wilma's no to a form, and to the page that the form leads to", () => {
  const status = (n: number) => () => new Response("<html>Virhe</html>", { status: n });
  const words = (form: string) => () =>
    /sign-up|refusal/.test(form)
      ? Response.json({ resultmessage: { message: "Aika on jo varattu", problem: "problem" } })
      : new Response('<div class="alert alert-danger">Ei onnistu</div>', { headers: { "Content-Type": "text/html" } });

  /** `leads`: Wilma takes the form and redirects to a page, which gives the answer; else the form itself gets it */
  async function answered(form: string, leads: boolean, answer: () => Response, name: string) {
    const parent = { username: `no ${form} ${name}`, password: "pw-1" };
    const { env, vault, wilma } = atWilma(parent);
    await signIn(vault, parent);
    let forms = 0;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const { pathname } = new URL(url);
      if (init.method === "POST" && pathname.startsWith("/!")) {
        forms++;
        return leads ? new Response(null, { status: 303, headers: { Location: "/after-the-form" } }) : answer();
      }
      return pathname === "/after-the-form" ? answer() : wilma.fetch(new Request(url, init));
    });
    const { content } = await withAccess(env, ORIGIN, FORMS[form]);
    expect(forms).toBe(1);
    return (content as { text: string }[])[0].text;
  }

  it("is told apart for an application for leave, where only a 403 and a 429 are sure", async () => {
    for (const n of [400, 403, 404, 429, 500]) {
      const after = await answered(LEAVE, true, status(n), `after ${n}`);
      expect(after, `${n} on the page after`).toMatch(/may have gone through: don't send it again/);
      const form = await answered(LEAVE, false, status(n), `form ${n}`);
      expect(form, `${n} to the form`).toMatch(n === 403 || n === 429 ? /^Wilma refused it: Wilma answered HTTP/ : /may have gone through: don't send it again/);
    }
  });

  it.each(Object.keys(FORMS).filter((form) => form !== LEAVE))("is told apart: %s", async (form) => {
    for (const n of [400, 403, 404, 429]) {
      const after = await answered(form, true, status(n), `after ${n}`);
      expect(after, `${n} on the page after`).toMatch(/may have gone through: don't send it again/);
      expect(after).not.toMatch(/refused|nothing (was )?(changed|sent)/i);
      expect(await answered(form, false, status(n), `form ${n}`), `${n} to the form`).toMatch(new RegExp(`Wilma refused it: Wilma answered HTTP ${n}; nothing was changed`));
    }
    for (const leads of [true, false]) expect(await answered(form, leads, words(form), `words ${leads}`)).toMatch(/Wilma refused it: .*(Ei onnistu|jo varattu)/);
  });
});

describe("a session that ends while a form is sent", () => {
  /** Another login to the account ends it just before the form reaches Wilma, or after, before the page that the form leads to */
  it.each(["before", "after"])("says whether the message may have been sent: %s", async (when) => {
    const parent = { username: `ended ${when}`, password: "pw-1" };
    const { env, vault, wilma } = atWilma(parent);
    await signIn(vault, parent);
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const isForm = init.method === "POST" && new URL(url).pathname.startsWith("/!");
      if (isForm && when === "before") wilma.endSessions();
      const answer = await wilma.fetch(new Request(url, init));
      if (isForm && when === "after") wilma.endSessions();
      return answer;
    });
    const { content } = await withAccess(env, ORIGIN, (a) => sendReplyWith(a, { student: "Aino", message_id: 602, mode: "private", text: "Selvä" }));
    const answer = (content as { text: string }[])[0].text;
    expect(wilma.school.sent).toHaveLength(when === "after" ? 1 : 0);
    expect(answer).toMatch(when === "after" ? /may have gone through: don't send it again/ : /Nothing was sent to Wilma. Calling this again/);
    if (when === "after") expect(answer).not.toMatch(/nothing was sent/i);
  });
});

describe("leave applied for siblings at the same time", () => {
  const children = ["Aino", "Eetu"];
  const say = ({ content }: { content: unknown }) => (content as { text: string }[])[0].text;

  it.each(["goes on", "had ended"])("reaches Wilma once for each, when the session %s", async (session) => {
    const parent = { username: `siblings ${session}`, password: "pw-1" };
    const { env, vault, wilma } = atWilma(parent);
    wilma.school.withoutApplications = null;
    await signIn(vault, parent);
    if (session === "had ended") wilma.endSessions();
    const answers = await Promise.all(children.map((child) => forChild(child, vault, (about) => withAccess(env, ORIGIN, (a) => applyLeaveWith(a, vault, { ...APPLICATION, student: child }, about)))));
    expect(answers.map((a) => JSON.parse(say(a)))).toMatchObject(children.map((child) => ({ student: { name: `Virtanen ${child}` }, done: true })));
    expect(wilma.school.sent.map((f) => f.path).sort()).toEqual(["/!101/forms/618/new", "/!102/forms/618/new"]);
  });

  it("says for which child nothing was sent, when two places log in at once, and the next call sends it", async () => {
    const parent = { username: "siblings in two places", password: "pw-1" };
    const { env, vault, wilma, hold } = atWilma(parent);
    wilma.school.withoutApplications = null;
    await signIn(vault, parent);
    // Cloudflare can run each call in a place of its own, which knows nothing of the other's login
    vi.resetModules();
    const other = { ...(await vi.importActual<typeof import("../src/wilma.js")>("../src/wilma.js")), ...(await import("../src/leave.js")) };
    wilma.endSessions();
    const login = hold("POST /login");
    const aino = forChild("Aino", vault, (about) => withAccess(env, ORIGIN, (a) => applyLeaveWith(a, vault, APPLICATION, about)));
    await login.arrived;
    const eetu = () => other.forChild("Eetu", vault, (about) => other.withAccess(env, ORIGIN, (a) => other.applyLeaveWith(a, vault, { ...APPLICATION, student: "Eetu" }, about)));
    expect(say(await eetu())).toMatch(/^Leave for Eetu: Another request is logging in.* Nothing was sent to Wilma\.$/);
    login.go();
    expect(say(await aino)).toContain('"done":true');
    expect(wilma.school.sent).toHaveLength(1);
    expect(say(await eetu())).toMatch(/Virtanen Eetu.*"done":true/);
    expect(wilma.accepted, "logins: the owner's and one more").toHaveLength(2);
  });
});

describe("a session that ends while leave is applied for", () => {
  async function ended(when: "form is read" | "before" | "after") {
    const parent = { username: `leave ended ${when}`, password: "pw-1" };
    const { env, vault, wilma } = atWilma(parent);
    await signIn(vault, parent);
    const claimLeave = vault.claimLeave.bind(vault);
    vi.spyOn(vault, "claimLeave").mockImplementationOnce(async (...args) => {
      // Another tool call finds the session ended, and logs in
      if (when === "form is read") {
        wilma.endSessions();
        await withAccess(env, ORIGIN, homework);
      }
      return claimLeave(...args);
    });
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const isForm = init.method === "POST" && new URL(url).pathname.startsWith("/!");
      if (isForm && when === "before") wilma.endSessions();
      const answer = await wilma.fetch(new Request(url, init));
      if (!isForm || when !== "after") return answer;
      // Wilma takes the form and leads to a page that asks for a login
      wilma.endSessions();
      return new Response(null, { status: 303, headers: { Location: "/!101/decisions" } });
    });
    const apply = async () => {
      const { content } = await forChild("Aino", vault, (about) => withAccess(env, ORIGIN, (a) => applyLeaveWith(a, vault, APPLICATION, about)));
      return (content as { text: string }[])[0].text;
    };
    return { first: await apply(), wilma, apply };
  }

  it.each(["form is read", "before"] as const)("says that nothing was sent, and lets the next call send it: %s", async (when) => {
    const { first, wilma, apply } = await ended(when);
    expect(first).toMatch(/Nothing was sent to Wilma. Calling this again/);
    expect(wilma.school.sent).toHaveLength(0);
    if (when === "before") vi.stubGlobal("fetch", (url: string, init: RequestInit) => wilma.fetch(new Request(url, init)));
    expect(await apply()).toContain('"done":true');
    expect(wilma.school.sent).toHaveLength(1);
  });

  it("says that it may have been sent, and holds the next one back", async () => {
    const { first, wilma, apply } = await ended("after");
    expect(first).toMatch(/may have gone through: don't send it again/);
    expect(first).not.toMatch(/nothing was sent/i);
    expect(await apply()).toMatch(/isn't known whether Wilma took it/);
    expect(wilma.school.sent).toHaveLength(1);
  });
});

describe("a send whose answer was lost for a reason with advice of its own", () => {
  it("doesn't say to try again when Wilma's answer came from outside Finland", async () => {
    const parent = { username: "abroad", password: "pw-1" };
    const { env, vault, wilma } = atWilma(parent);
    env.WILMA_ALLOWED_COLOS = "HEL";
    await signIn(vault, parent);
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const answer = await wilma.fetch(new Request(url, init));
      if (init.method === "POST" && new URL(url).pathname.startsWith("/!")) answer.headers.set("cf-ray", "abc-FRA");
      return answer;
    });
    const { content } = await withAccess(env, ORIGIN, (a) => sendReplyWith(a, { student: "Aino", message_id: 602, mode: "private", text: "Selvä" }));
    const answer = (content as { text: string }[])[0].text;
    expect(wilma.school.sent).toHaveLength(1);
    expect(answer).toMatch(/outside Finland.*may have gone through: don't send it again/);
    expect(answer).not.toMatch(/try again/i);
  });
});

describe("tool logins", () => {
  it("lets one tool call at a time log in with a saved login; the others are told to wait", async () => {
    const { env, vault } = setup();
    await vault.saveLogin(LOGIN, "{}", false);
    const { login, version } = await vault.loginWithVersion();
    const tries = await Promise.allSettled([1, 2, 3].map(() => toolAccount(env, login!, version).password!()));
    expect(tries.filter((t) => t.status === "fulfilled")).toHaveLength(1);
    expect(tries.filter((t) => t.status === "rejected").map((t) => (t as PromiseRejectedResult).reason.reason)).toEqual(["login-busy", "login-busy"]);
  });

  it("keeps the old login's turn when a new login takes its own", async () => {
    const { vault } = setup();
    expect(await vault.claimToolLogin(1)).toEqual({ ok: true });
    // The owner saved login 2 meanwhile; a call with it logs in on its own turn
    expect(await vault.claimToolLogin(2)).toEqual({ ok: true });
    // Another call still on login 1 must not get a second try with that password
    expect(await vault.claimToolLogin(1)).toEqual({ ok: false, reason: "login-busy" });
  });

  it("doesn't log in with a login Wilma has refused", async () => {
    const { env, vault } = setup();
    await vault.saveLogin(LOGIN, "{}", false);
    const { login, version } = await vault.loginWithVersion();
    await vault.markLoginRejected(version);
    await expect(toolAccount(env, login!, version).password!()).rejects.toMatchObject({ reason: "login-rejected" });
  });
});

describe("two-step codes from the saved setup key", () => {
  const totpSecret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  /** When a code's 30 seconds begin */
  const START = 60_000_000 * CODE_MS;

  /**
   * This Wilma takes each code once. `sent`: whether it took the ones it got
   * from tool calls. The owner signed in with the key 28 seconds before, and
   * Wilma has ended that session.
   */
  async function withKey(username: string) {
    const used = new Set<string>();
    const sent: boolean[] = [];
    const at = { ...atWilma({ username, password: "pw-1", takesCode }), used, sent, keyChanged: false, answerLost: false };
    async function takesCode(code: string) {
      const taken = !at.keyChanged && code === (await totpCode(totpSecret)) && !used.has(code);
      sent.push(taken);
      used.add(code);
      if (at.answerLost) throw new TypeError("fetch failed");
      return taken;
    }
    const login = { baseUrl: HELSINKI, username, password: "pw-1", totpSecret };
    const client = await WilmaClient.login(login, () => totpCode(totpSecret), { transport: workersTransport(new Set()) });
    await at.vault.saveLogin(login, client.exportSession(), true);
    at.wilma.endSessions();
    sent.length = 0;
    vi.setSystemTime(START + 2_000);
    return at;
  }

  /** WebCrypto's work under way, which it does in threads of its own */
  let working = 0;
  /** Moves the clock on, but not while WebCrypto works: on a busy computer, the code's 30 seconds would be over by then. */
  const tick = () => (working ? new Promise((resolve) => setImmediate(resolve)) : vi.advanceTimersByTimeAsync(20));
  /** The answer, on a clock that runs by itself, and how long it took on that clock */
  async function answered<T>(work: Promise<T>): Promise<{ answer: T; ms: number }> {
    const start = Date.now();
    let done = false;
    work.then(() => (done = true), () => (done = true));
    while (!done) await tick();
    return { answer: await work, ms: Date.now() - start };
  }
  /** One tool call that reads the homework */
  const asks = (at: Awaited<ReturnType<typeof withKey>>) =>
    answered(duringCall(new AbortController().signal, () => withAccess(at.env, ORIGIN, homework)));
  const rejected = async (vault: Vault) => (await answered(vault.loginVersion().then((v) => vault.loginRejected(v)))).answer;

  beforeEach(() => {
    vi.useFakeTimers({ now: START - 26_000, toFake: ["setTimeout", "clearTimeout", "Date"] });
    for (const name of ["importKey", "encrypt", "decrypt", "digest", "sign"] as const) {
      const work = crypto.subtle[name].bind(crypto.subtle) as (...args: unknown[]) => Promise<never>;
      vi.spyOn(crypto.subtle, name).mockImplementation((...args: unknown[]) => (working++, work(...args).finally(() => working--)));
    }
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(["Wilma has ended the session", "someone logged out of Wilma"])("waits for the next code when the owner has just used this one in the browser: %s", async (before) => {
    const { answer: at } = await answered(withKey(`key-1 ${before}`));
    if (before.startsWith("someone")) await answered(logout(at.env));
    at.used.add(await totpCode(totpSecret));
    const { answer, ms } = await asks(at);
    expect(answer.isError).toBeFalsy();
    expect(at.sent).toEqual([false, true]);
    expect(ms).toBeLessThan(CODE_MS + 2_000);
    expect(await rejected(at.vault)).toBe(false);
  });

  it("gives each login a code of its own", async () => {
    const { answer: at } = await answered(withKey("key-2"));
    expect((await asks(at)).ms).toBeLessThan(2_000);
    for (let n = 0; n < 2; n++) {
      at.wilma.endSessions();
      expect((await asks(at)).answer.isError).toBeFalsy();
    }
    expect(at.sent).toEqual([true, true, true]);
  });

  it("doesn't send a code again when Wilma's answer to it was lost", async () => {
    const { answer: at } = await answered(withKey("key-6"));
    at.used.add(await totpCode(totpSecret));
    const lost = asks(at);
    while (!at.sent.length) await tick();
    at.answerLost = true;
    expect((await lost).answer.isError).toBe(true);
    at.answerLost = false;
    expect(JSON.stringify((await asks(at)).answer)).toContain("Don't retry before");
    vi.setSystemTime(Date.now() + LIMITS.toolLoginMs);
    expect((await asks(at)).answer.isError).toBeFalsy();
    expect(at.sent).toEqual([false, true, true]);
    expect(await rejected(at.vault)).toBe(false);
  });

  const answersCodeWith = (answer: () => Response) => {
    const wilma = fetch;
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => (url.endsWith("/otp/check") ? Promise.resolve(answer()) : wilma(url, init)));
    return () => vi.stubGlobal("fetch", wilma);
  };
  const webPage = (status: number) => () => new Response("<html>Huoltokatko</html>", { status, headers: { "Content-Type": "text/html" } });
  const UNCLEAR: [string, () => Response][] = [
    ["a web page, 200", webPage(200)],
    ["a web page, 403", webPage(403)],
    ["JSON, 429", () => Response.json({ error: "Too many requests" }, { status: 429 })],
    ["JSON with a no, 429", () => Response.json({ success: false }, { status: 429 })],
    ["JSON without a yes or no", () => Response.json({ message: "?" })],
  ];

  it.each(UNCLEAR)("keeps the login after an unclear answer to the code, and tries it again only after a pause: %s", async (kind, answer) => {
    const { answer: at } = await answered(withKey(`key-8 ${kind}`));
    const tried = at.wilma.passwordsTried;
    const worksAgain = answersCodeWith(answer);
    for (let call = 0; call < 3; call++) {
      const text = JSON.stringify((await asks(at)).answer);
      expect(text).toContain("try it again in 10 minutes");
      expect(text).not.toContain("/signin?t=");
    }
    expect(at.wilma.passwordsTried - tried).toBe(1);
    expect(await rejected(at.vault)).toBe(false);
    worksAgain();
    vi.setSystemTime(Date.now() + LIMITS.loginPauseMs);
    expect((await asks(at)).answer.isError).toBeFalsy();
  });

  it("tries again after 30 seconds when Wilma was away at the code", async () => {
    const { answer: at } = await answered(withKey("key-10"));
    const tried = at.wilma.passwordsTried;
    const worksAgain = answersCodeWith(webPage(503));
    expect(JSON.stringify((await asks(at)).answer)).toContain("try it again in 30 seconds");
    expect(JSON.stringify((await asks(at)).answer)).toContain("Don't retry before");
    expect(at.wilma.passwordsTried - tried).toBe(1);
    worksAgain();
    vi.setSystemTime(Date.now() + LIMITS.toolLoginMs);
    expect((await asks(at)).answer.isError).toBeFalsy();
  });

  it("pauses too when the login that failed was to confirm a send, and still says it may have gone through", async () => {
    const { answer: at } = await answered(withKey("key-9"));
    const tried = at.wilma.passwordsTried;
    answersCodeWith(webPage(429));
    const send = withAccess(at.env, ORIGIN, async (access) => {
      try {
        return await sendOnce(() => homework(access));
      } catch (err) {
        const answer = writeError(err, "the report", "Check Wilma.");
        if (answer) return answer;
        throw err;
      }
    });
    expect(JSON.stringify((await answered(send)).answer)).toMatch(/may have gone through: don't send it again. Check Wilma\."/);
    expect(JSON.stringify((await asks(at)).answer)).toContain("try it again in 10 minutes");
    expect(at.wilma.passwordsTried - tried).toBe(1);
  });

  it("gives logins made in different places at once different codes, or tells them to wait", async () => {
    const { answer: at } = await answered(withKey("key-3"));
    const { login, version } = (await answered(at.vault.loginWithVersion())).answer;
    // Cloudflare may run the server in several places: each has a client of its own
    const codes = Array.from({ length: 3 }, () => toolAccount(at.env, login!, version).mfa!("fk"));
    const { answer: got } = await answered(Promise.allSettled(codes));
    const given = got.filter((g) => g.status === "fulfilled").map((g) => g.value);
    expect(given).toEqual([await totpCode(totpSecret, START), await totpCode(totpSecret, START + CODE_MS)]);
    expect(got.filter((g) => g.status === "rejected").map((g) => g.reason.message)).toEqual([expect.stringContaining("Try again in a few seconds")]);
  });

  it("finds out that the key is wrong within one call", async () => {
    const { answer: at } = await answered(withKey("key-4"));
    at.keyChanged = true;
    const { answer, ms } = await asks(at);
    expect(JSON.stringify(answer)).toContain("the key may be wrong");
    expect(ms).toBeLessThan(CODE_MS + 2_000);
    expect(await rejected(at.vault)).toBe(true);
  });

  it("waits once in a call, also when a slow Wilma refuses the code after the next one has begun", async () => {
    const { answer: at } = await answered(withKey("key-7"));
    at.keyChanged = true;
    const wilma = fetch;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (at.sent.length > 1) await new Promise((resolve) => setTimeout(resolve, 8_000));
      return wilma(url, init);
    });
    expect(JSON.stringify((await asks(at)).answer)).toContain("Try again in a few seconds");
    expect(at.sent).toEqual([false, false, false]);
    // It may have been the slowness: the login is kept, and the next call waits anew
    expect(await rejected(at.vault)).toBe(false);
    at.keyChanged = false;
    expect((await asks(at)).answer.isError).toBeFalsy();
  });

  it("keeps the login's turn while it waits, however late it began", async () => {
    let now = START - 2_000;
    const vault = new Vault(memoryStorage(), { encryptionKey: KEY }, () => now);
    const turn = () => answered(vault.claimToolLogin(1)).then((t) => t.answer.ok);
    const code = () => answered(vault.claimCode(1)).then((c) => c.answer);
    expect(await turn()).toBe(true);
    now = START + 1_000;
    expect(await code()).toMatchObject({ ok: true });
    expect(await code()).toMatchObject({ ok: false, retryAfterMs: CODE_MS - 1_000 });
    // 31 seconds after the turn began
    now = START + CODE_MS - 1_000;
    expect(await turn()).toBe(false);
    now = START + CODE_MS;
    expect(await code()).toMatchObject({ ok: true });
    expect(await turn()).toBe(false);
    now = START + 2 * CODE_MS;
    expect(await turn()).toBe(true);
  });

  it("stops waiting when the assistant gives the call up, and logs in for nobody", async () => {
    const { answer: at } = await answered(withKey("key-5"));
    at.used.add(await totpCode(totpSecret));
    const [there, here] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "1" });
    await answered(Promise.all([createServer("test", at.env, ORIGIN).connect(here), client.connect(there)]));
    const ask = (signal?: AbortSignal) => client.callTool({ name: "wilma_homework", arguments: { student: "Aino" } }, { signal });
    const givingUp = new AbortController();
    const first = ask(givingUp.signal).catch(() => "given up");
    while (!at.sent.length) await tick();
    // Shares the first one's login
    const second = ask();
    await answered(new Promise((resolve) => setTimeout(resolve, 1_000)));
    givingUp.abort();
    expect((await answered(first)).answer).toBe("given up");
    const { answer, ms } = await answered(second);
    expect(JSON.stringify(answer)).toContain("Try again in a few seconds");
    expect(ms).toBeLessThan(1_000);
    await answered(new Promise((resolve) => setTimeout(resolve, 2 * CODE_MS)));
    expect(at.sent).toHaveLength(1);
    expect((await answered(ask())).answer.isError).toBeFalsy();
  });
});

describe("a login that Cloudflare cut short", () => {
  it("is no longer waited for once a call has met it", async () => {
    const parent = { username: "cut-1", password: "pw-1" };
    const { env, vault } = atWilma(parent);
    await signIn(vault, parent);
    expect((await withAccess(env, ORIGIN, homework)).isError).toBeFalsy();
    const loads = vi.spyOn(vault, "loadSession");
    // What the Workers runtime says to whoever awaits it
    const answer = await withAccess(env, ORIGIN, async () => {
      throw new Error("This promise was created by a request that has since ended, so it can never settle.");
    });
    expect(JSON.stringify(answer)).toContain("Try again in a few seconds");
    expect((await withAccess(env, ORIGIN, homework)).isError).toBeFalsy();
    expect(loads, "a new client, which goes on with the saved session").toHaveBeenCalledTimes(1);
  });
});

describe("PIN checks", () => {
  it("counts every wrong PIN when many arrive together from one network", async () => {
    const { vault } = setup();
    const results = await Promise.all(Array.from({ length: 20 }, () => vault.checkPin("0000", "net-a")));
    expect(results.filter((r) => !r.ok && r.reason === "wrong")).toHaveLength(LIMITS.maxFailures - 1);
    expect((await vault.checkPin(PIN, "net-a")).ok).toBe(false);
  });

  it("keeps the 50 a day over any 24 hours, not per fixed window", async () => {
    let now = 1_000_000;
    const vault = new Vault(memoryStorage(), { pin: PIN, encryptionKey: KEY }, () => now);
    // One wrong PIN opens the window; 48 more just before 24 hours have passed
    await vault.checkPin("0000", "net-0");
    now += LIMITS.dayMs - 60_000;
    for (let n = 1; n < LIMITS.maxFailuresPerDay; n++) await vault.checkPin("0000", `net-${n}`);
    // Just past the first one's 24 hours, only that one has aged out
    now += 120_000;
    expect((await vault.checkPin("0000", "late-1")).ok).toBe(false);
    expect(await vault.checkPin(PIN, "owner")).toMatchObject({ ok: false, reason: "locked-for-all" });
  });
});
