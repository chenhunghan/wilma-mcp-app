/**
 * Wilma allows one session per account, and each login ends the one before
 * it: the server goes on with the session it has, whichever of its requests
 * made it.
 */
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
