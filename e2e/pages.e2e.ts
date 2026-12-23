/** The start pages and Settings in a real browser: copying, going on, and who can use them. */
import { expectAccessible } from "./support/accessible.js";
import { PARENT, TWO_STEP_PARENT, expect, test } from "./support/fixtures.js";
import { enterCode, enterPin, expectBackInChatApp, logInToWilma, startConnect } from "./support/flows.js";
import { TEST_PIN } from "./support/worker.js";

test("the start page: pick an assistant, copy the address, go on to its steps", async ({ page, context, worker }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: worker.origin });
  await page.goto(worker.href);
  await expectAccessible(page);
  await page.getByRole("link", { name: "Claude" }).click();
  await expectAccessible(page);
  await page.getByRole("link", { name: "Copy" }).click();
  await expect(page.getByRole("heading", { name: "Add it in Claude" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(new URL("/mcp", worker).href);
  await expectAccessible(page);
});

test("text twice as large still fits, on any window", async ({ page, worker }) => {
  for (const width of [320, 620, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    for (const path of ["/", "/?for=claude", "/settings"]) {
      await page.goto(new URL(path, worker).href);
      // As the browser's own text size setting does
      await page.addStyleTag({ content: "html { font-size: 200%; }" });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${path} at ${width}`).toBeLessThanOrEqual(0);
    }
  }
});

test("where the browser doesn't allow copying, the address is selected to copy by hand, and the next press goes on", async ({ page, worker }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("no")) } });
  });
  await page.goto(new URL("/?for=chatgpt", worker).href);
  await page.getByRole("link", { name: "Copy" }).click();
  const goOn = page.getByRole("link", { name: "I copied it" });
  await expect(goOn).toBeVisible();
  expect(await page.evaluate(() => getSelection()!.toString())).toBe(new URL("/mcp", worker).href);
  await expectAccessible(page);
  await goOn.click();
  await expect(page.getByRole("heading", { name: "Add it in ChatGPT" })).toBeVisible();
});

test("Settings: the PIN, log in to another account, disconnect, done", async ({ page, worker, chatApp, browserReports }) => {
  const connection = await startConnect(page, worker, chatApp);
  await enterPin(page);
  await expectBackInChatApp(page, worker, chatApp, connection, browserReports.documents, () => logInToWilma(page, PARENT));

  await page.goto(new URL("/settings", worker).href);
  await expectAccessible(page);
  await page.getByLabel("Your PIN").fill(TEST_PIN);
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expectAccessible(page);

  await page.getByRole("link", { name: /Wilma login/ }).click();
  await page.getByRole("button", { name: /Log in again/ }).click();
  await expect(page.getByLabel("Username")).toHaveValue(PARENT.username);
  await page.getByRole("button", { name: "Another school" }).click();
  await expect(page.getByLabel("City or school")).toBeVisible();
  // The fake Wilma answers only as Helsinki's
  await logInToWilma(page, TWO_STEP_PARENT);
  await enterCode(page, TWO_STEP_PARENT.otp!);
  await expect(page.getByRole("heading", { name: "Done, you're logged in" })).toBeVisible();
  await page.getByRole("link", { name: "Back to Settings" }).click();
  await page.getByRole("link", { name: /Wilma login/ }).click();
  await expect(page.getByText(TWO_STEP_PARENT.username)).toBeVisible();
  await page.getByRole("link", { name: "Back" }).click();

  await page.getByRole("link", { name: /Assistants/ }).click();
  await page.getByRole("link", { name: /E2E chat app/ }).click();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByRole("heading", { name: "E2E chat app is disconnected" })).toBeVisible();
  await page.getByRole("link", { name: "Back to Settings" }).click();
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(page.getByRole("heading", { name: "Settings are closed" })).toBeVisible();
});
