/**
 * Connecting a chat app through /authorize, end to end in Chromium: the
 * redirect back to the app must survive the app's own second redirect (CSP
 * form-action is checked at every hop of a redirect after a form post).
 */
import { PARENT, TWO_STEP_PARENT, expect, test } from "./support/fixtures.js";
import { enterCode, enterPin, expectBackInChatApp, logInToWilma, startConnect } from "./support/flows.js";

test("a chat app connects: wrong PIN, PIN, Wilma login, Connected, back through the app's redirect, code for a token", async ({
  page,
  worker,
  wilma,
  chatApp,
  browserReports,
}) => {
  const connection = await startConnect(page, worker, chatApp);
  await expect(page.getByText("An app calling itself E2E chat app")).toBeVisible();

  browserReports.expectStatus(400);
  await enterPin(page, "0000");
  await expect(page.getByRole("alert").filter({ hasText: "That PIN isn't right." })).toBeVisible();
  await enterPin(page);

  await expectBackInChatApp(page, worker, chatApp, connection, browserReports.documents, () => logInToWilma(page, PARENT));
  expect(wilma.accepted).toEqual([{ username: PARENT.username, password: PARENT.password }]);
  expect(wilma.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
    "GET /login",
    "GET /token",
    "POST /login",
    "GET /",
  ]);
});

test("a chat app connects to a Wilma account with two-step verification: wrong code, then the right one", async ({
  page,
  worker,
  wilma,
  chatApp,
  browserReports,
}) => {
  const connection = await startConnect(page, worker, chatApp);
  await enterPin(page);
  await logInToWilma(page, TWO_STEP_PARENT);

  browserReports.expectStatus(400);
  await enterCode(page, "000000");
  await expect(page.getByRole("alert").filter({ hasText: "Wilma didn't accept that code." })).toBeVisible();
  await expectBackInChatApp(page, worker, chatApp, connection, browserReports.documents, () => enterCode(page, TWO_STEP_PARENT.otp!));
  expect(wilma.accepted).toEqual([
    { username: TWO_STEP_PARENT.username, password: TWO_STEP_PARENT.password, otp: TWO_STEP_PARENT.otp },
  ]);
});

test("a second chat app connects while Wilma is logged in: the PIN goes straight to Connected", async ({
  page,
  worker,
  wilma,
  chatApp,
  browserReports,
}) => {
  const first = await startConnect(page, worker, chatApp);
  await enterPin(page);
  await expectBackInChatApp(page, worker, chatApp, first, browserReports.documents, () => logInToWilma(page, PARENT));
  const wilmaRequests = wilma.requests.length;

  const second = await startConnect(page, worker, chatApp);
  await expectBackInChatApp(page, worker, chatApp, second, browserReports.documents, () => enterPin(page));
  expect(wilma.requests.length, "no Wilma login for the second app").toBe(wilmaRequests);
});
