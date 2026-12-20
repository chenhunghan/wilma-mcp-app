/**
 * The one-time sign-in link (/signin?t=…), as the wilma_login tool hands it
 * to a chat app: the person opens it, possibly in another browser, and logs
 * in to Wilma again there. The link is made by the Worker itself, over /mcp
 * with the token the chat app got.
 */
import { PARENT, expect, test } from "./support/fixtures.js";
import { RENEWED, bindingCookies, signInStep } from "./support/browser.js";
import { enterPin, expectBackInChatApp, logInToWilma, startConnect } from "./support/flows.js";
import { callTool } from "./support/oauth.js";

test("a one-time sign-in link from wilma_login: prefilled Wilma, wrong password, password, Logged in, link used up", async ({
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
  await expect(signin.getByRole("heading", { name: "Log in to Wilma" })).toBeVisible();
  await expect(signin.getByLabel("School's Wilma")).toHaveValue("Helsingin kaupunki");
  await expect(signin.getByLabel("Wilma username")).toHaveValue(PARENT.username);
  expect(await bindingCookies(phone.context, worker)).toHaveLength(1);

  const wrong = await signInStep(signin, () => logInToWilma(signin, { ...PARENT, password: "wrong" }, ""));
  expect(wrong.status).toBe(400);
  expect(wrong.setCookies).toEqual([expect.stringMatching(RENEWED)]);
  await expect(signin.getByRole("alert").filter({ hasText: "Wilma didn't accept that username and password." })).toBeVisible();

  const done = await signInStep(signin, () => logInToWilma(signin, PARENT, ""));
  expect(done.status).toBe(200);
  expect(done.setCookies).toEqual([expect.stringMatching(/Max-Age=0$/)]);
  await expect(signin.getByRole("heading", { name: "Logged in to Wilma" })).toBeVisible();
  expect(wilma.accepted).toHaveLength(2);

  await signin.goto(link!);
  await expect(signin.getByText("This sign-in link has expired or was already used.")).toBeVisible();
});
