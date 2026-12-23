/**
 * The one-time sign-in link (/signin?t=…), as the wilma_login tool hands it
 * to a chat app: the person opens it, possibly in another browser, and logs
 * in to Wilma again there. The link is made by the Worker itself, over /mcp
 * with the token the chat app got.
 */
import { expectAccessible } from "./support/accessible.js";
import { PARENT, expect, test } from "./support/fixtures.js";
import { RENEWED, bindingCookies, signInStep } from "./support/browser.js";
import { enterPin, expectBackInChatApp, logInToWilma, startConnect } from "./support/flows.js";
import { callTool } from "./support/oauth.js";
import { TEST_PIN } from "./support/worker.js";

test("a one-time sign-in link from wilma_login: PIN, the saved account, wrong password, password, Done, link used up", async ({
  page,
  worker,
  wilma,
  chatApp,
  browserReports,
  otherBrowser,
}) => {
  const connection = await startConnect(page, worker, chatApp);
  await enterPin(page);
  const tokens = await expectBackInChatApp(page, worker, chatApp, connection, browserReports.documents, () => logInToWilma(page, PARENT));

  const answer = await callTool(worker, tokens.access_token, "wilma_login");
  const link = /^http:\/\/127\.0\.0\.1:\d+\/signin\?t=\S+$/m.exec(answer)?.[0];
  expect(link, `a sign-in link in the tool's answer:\n${answer}`).toBeDefined();

  // Opened on another device: no cookies from the connect above
  const phone = await otherBrowser();
  phone.reports.expectStatus(400);
  phone.reports.expectStatus(410);
  const signin = await phone.context.newPage();
  await signin.goto(link!);
  // A login is saved, so whoever holds the link needs the PIN before guessing its password
  await expect(signin.getByRole("heading", { name: "Enter your PIN" })).toBeVisible();
  await expectAccessible(signin);
  await expect(signin.getByLabel("Wilma password")).toHaveCount(0);
  const wrongPin = await signInStep(signin, async () => {
    await signin.getByLabel("Your PIN").fill("0000");
    await signin.getByRole("button", { name: "Next" }).click();
  });
  expect(wrongPin.status).toBe(400);
  await expect(signin.getByRole("alert").filter({ hasText: "That PIN isn't right." })).toBeVisible();
  await signInStep(signin, async () => {
    await signin.getByLabel("Your PIN").fill(TEST_PIN);
    await signin.getByRole("button", { name: "Next" }).click();
  });
  await expect(signin.getByRole("heading", { name: "Log in to Wilma again" })).toBeVisible();
  await expect(signin.getByText("Helsingin kaupunki")).toBeVisible();
  await expect(signin.getByLabel("Username")).toHaveValue(PARENT.username);
  await expect(signin.getByLabel("Username")).not.toBeEditable();
  await expectAccessible(signin);
  expect(await bindingCookies(phone.context, worker)).toHaveLength(1);

  const logIn = async (password: string) => {
    await signin.getByLabel("Wilma password").fill(password);
    await signin.getByRole("button", { name: "Log in" }).click();
  };
  const wrong = await signInStep(signin, () => logIn("wrong"));
  expect(wrong.status).toBe(400);
  expect(wrong.setCookies).toEqual([expect.stringMatching(RENEWED)]);
  await expect(signin.getByRole("alert").filter({ hasText: "Wilma didn't accept that." })).toBeVisible();

  const done = await signInStep(signin, () => logIn(PARENT.password));
  expect(done.status).toBe(200);
  expect(done.setCookies).toEqual([expect.stringMatching(/Max-Age=0$/)]);
  await expect(signin.getByRole("heading", { name: "Done, you're logged in" })).toBeVisible();
  expect(wilma.accepted).toHaveLength(2);

  await signin.goto(link!);
  await expect(signin.getByRole("heading", { name: "This link doesn't work any more" })).toBeVisible();
});
