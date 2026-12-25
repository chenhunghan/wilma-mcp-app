/**
 * Wilma allows one session per account, and each login ends the one before
 * it: the server goes on with the session it has, whichever of its requests
 * made it, and tool calls at the same time share one login.
 */
import type { Client } from "@modelcontextprotocol/client";
import { PARENT, expect, test } from "./support/fixtures.js";
import { enterPin, expectBackInChatApp, logInToWilma, startConnect } from "./support/flows.js";
import { connectClient } from "./support/oauth.js";

test("the saved Wilma session is continued by calls made together, and replaced when Wilma has ended it", async ({
  page,
  server,
  wilma,
  chatApp,
  browserReports,
}) => {
  const connection = await startConnect(page, server.url, chatApp);
  await enterPin(page);
  const { access_token } = await expectBackInChatApp(page, server.url, chatApp, connection, browserReports.documents, () => logInToWilma(page, PARENT));
  const client = await connectClient(server.url, access_token);
  const homework = async () => JSON.stringify(await client.callTool({ name: "wilma_homework", arguments: { student: "Aino" } }));
  const [signedIn] = wilma.live;

  // The first calls this server gets
  for (const answer of await Promise.all(Array.from({ length: 6 }, homework))) expect(answer).toContain("s. 42 teht. 1–4 (101)");
  expect(wilma.live, "no new login").toEqual([signedIn]);

  wilma.endSessions();
  expect(await homework()).toContain("s. 42 teht. 1–4 (101)");
  const [renewed] = wilma.live;
  await expect.poll(() => server.savedSession(PARENT.username), "a later request's login is saved").toContain(`"${renewed}"`);
});

test.describe("a tool call given up while Wilma answers its login", () => {
  test.describe.configure({ mode: "parallel" });

  /** Miniflare notices that a connection closed when it next writes to it, every 10 seconds */
  const NOTICED_MS = 13_000;
  const HOMEWORK = "s. 42 teht. 1–4 (101)";
  const homework = async (client: Client, signal?: AbortSignal) =>
    JSON.stringify(await client.callTool({ name: "wilma_homework", arguments: { student: "Aino" } }, { signal }));

  /** Two assistants that have read the homework; then Wilma ended the session */
  const connected = test.extend<{ clients: [Client, Client] }>({
    clients: async ({ page, server, wilma, chatApp, browserReports }, use) => {
      const connection = await startConnect(page, server.url, chatApp);
      await enterPin(page);
      const { access_token } = await expectBackInChatApp(page, server.url, chatApp, connection, browserReports.documents, () => logInToWilma(page, PARENT));
      const clients = await Promise.all([connectClient(server.url, access_token), connectClient(server.url, access_token)]);
      for (const client of clients) expect(await homework(client)).toContain(HOMEWORK);
      wilma.endSessions();
      wilma.requests.length = 0;
      await use(clients);
    },
  });

  for (const how of ["the assistant cancels it", "the connection closes"]) {
    connected(`leaves the calls that share the login their answers, and later ones too: ${how}`, async ({ page, wilma, clients: [givesUp, stays] }) => {
      const login = wilma.hold("GET /token");
      const cancel = new AbortController();
      const first = homework(givesUp, cancel.signal).catch(() => "given up");
      await login.arrived;
      const second = homework(stays);
      if (how === "the connection closes") await givesUp.close();
      else cancel.abort();
      expect(await first).toBe("given up");
      await page.waitForTimeout(NOTICED_MS);
      login.go();
      expect(await second).toContain(HOMEWORK);
      expect(await homework(stays)).toContain(HOMEWORK);
      expect(wilma.passwordsTried).toBe(1);
    });
  }

  connected("doesn't get a refused password tried again", async ({ page, wilma, clients: [givesUp, stays] }) => {
    wilma.changePassword(PARENT.username, "changed in Wilma");
    const login = wilma.hold("POST /login");
    const first = homework(givesUp).catch(() => "given up");
    await login.arrived;
    await givesUp.close();
    expect(await first).toBe("given up");
    await page.waitForTimeout(NOTICED_MS);
    login.go();
    await expect.poll(() => homework(stays)).toContain("Wilma rejected the saved login");
    expect(wilma.passwordsTried).toBe(1);
  });
});
