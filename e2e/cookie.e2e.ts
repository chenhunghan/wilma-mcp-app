/**
 * The cookie that binds a sign-in to one browser (__Host-wm-<id>). It must
 * be set again, with its full Max-Age, on every step: a sign-in whose steps
 * together take longer than the first cookie's life must not die as "expired".
 */
import { TWO_STEP_PARENT, expect, test } from "./support/fixtures.js";
import { RENEWED, ageBindingCookies, bindingCookies, signInStep } from "./support/browser.js";
import { TEST_PIN } from "./support/worker.js";
import { enterCode, enterPin, expectBackInChatApp, logInToWilma, pickSchool, startConnect } from "./support/flows.js";

const LIFETIME = 15 * 60;

test("every step sets the binding cookie again with its full Max-Age, so a slow sign-in doesn't expire", async ({
  page,
  context,
  worker,
  chatApp,
  browserReports,
}) => {
  browserReports.expectStatus(400);
  const connection = await startConnect(page, worker, chatApp);
  const [first] = await bindingCookies(context, worker);
  expect(first, "the first page sets the cookie").toBeDefined();

  /** Ages the cookie to one minute left, runs the step, and checks the browser has 15 minutes again */
  const slowStep = async (name: string, action: () => Promise<void>) => {
    await ageBindingCookies(context, worker, 60);
    const step = await signInStep(page, action);
    expect(step.setCookies, `${name}: Set-Cookie`).toEqual([expect.stringMatching(RENEWED)]);
    const cookies = await bindingCookies(context, worker);
    expect(cookies.map((c) => c.name), `${name}: the same sign-in's cookie`).toEqual([first!.name]);
    expect(cookies[0]!.expires - Date.now() / 1000, `${name}: seconds the browser keeps the cookie`).toBeGreaterThan(LIFETIME - 30);
    return step;
  };

  expect((await slowStep("wrong PIN", () => enterPin(page, "9999"))).status).toBe(400);
  await slowStep("PIN", () => enterPin(page));
  await slowStep("school", () => pickSchool(page, "Helsingin kaupunki"));
  await slowStep("Wilma login", async () => {
    await page.getByLabel("Username").fill(TWO_STEP_PARENT.username);
    await page.getByLabel("Wilma password").fill(TWO_STEP_PARENT.password);
    await page.getByRole("button", { name: "Log in" }).click();
  });
  await expect(page.getByRole("heading", { name: "Enter the code from your phone" })).toBeVisible();
  expect((await slowStep("wrong code", () => enterCode(page, "123456"))).status).toBe(400);

  await ageBindingCookies(context, worker, 60);
  await expectBackInChatApp(page, worker, chatApp, connection, browserReports.documents, () => enterCode(page, TWO_STEP_PARENT.otp!));
  expect(await bindingCookies(context, worker), "the last step clears the cookie").toEqual([]);
});

test("a post without the sign-in's cookie gets the expired page with its reason", async ({
  page,
  context,
  worker,
  chatApp,
  browserReports,
  otherBrowser,
}) => {
  await startConnect(page, worker, chatApp);
  const tx = await page.locator('input[name="tx"]').getAttribute("value");
  const [cookie] = await bindingCookies(context, worker);

  // The same form, posted from another browser: a page on the Worker's origin
  // (served by the test) with the sign-in's id and the right PIN
  const other = await otherBrowser();
  other.reports.expectStatus(400);
  const form = await other.context.newPage();
  const formUrl = new URL("/e2e/replayed-form", worker).href;
  await form.route(formUrl, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><form method="post" action="/authorize"><input name="tx" value="${tx}"><input name="pin" value="${TEST_PIN}"><button>Continue</button></form>`,
    }),
  );
  const replay = async (reason: string) => {
    await form.goto(formUrl);
    const step = await signInStep(form, () => form.getByRole("button", { name: "Continue" }).click());
    expect(step.status).toBe(400);
    await expect(form.getByRole("heading", { name: "This page is too old" })).toBeVisible();
    await form.getByText("Why?").click();
    await expect(form.getByText(`(${reason})`)).toBeVisible();
  };

  await replay("no-cookie");
  await other.context.addCookies([
    {
      name: cookie!.name,
      value: "not-this-browsers-secret",
      domain: worker.hostname,
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "Strict",
    },
  ]);
  await replay("other-cookie");

  // The refused posts left the sign-in alone; then its cookie runs out in the first browser
  browserReports.expectStatus(400);
  await ageBindingCookies(context, worker, 1);
  await page.waitForTimeout(1500);
  expect(await bindingCookies(context, worker), "the browser dropped the expired cookie").toEqual([]);
  await enterPin(page);
  await page.getByText("Why?").click();
  await expect(page.getByText("(no-cookie)")).toBeVisible();
});
