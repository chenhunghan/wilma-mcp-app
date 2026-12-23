/** A pressed button until the next page comes (`BUSY_SCRIPT` in src/html.ts). */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Page } from "@playwright/test";
import { page as pageOf, pick, takesLong } from "../src/html.js";
import { expectAccessible } from "./support/accessible.js";
import { PARENT, expect, test as base } from "./support/fixtures.js";
import { enterPin, expectBackInChatApp, pickSchool, startConnect } from "./support/flows.js";
import { TEST_PIN } from "./support/worker.js";

const LOGS_IN = takesLong("Logging in…", "Still logging in. It's taking longer than usual.");
/** One button of each kind, with an answer that never comes, unless `to` says where it does. */
const buttons = (to: string) => `<form method="post" action="${to}"><div class="fields">${pick("Log out", "For now", { name: "a", value: "1" })}</div>
<div class="end"><button class="go"${LOGS_IN}>Log in</button><button class="quiet">Another school</button></div></form>`;

const test = base.extend<{ site: string }>({
  site: async ({}, use) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url!, "http://127.0.0.1");
      if (url.pathname === "/held") return;
      const answer = pageOf({ title: url.pathname === "/done" ? "Done" : "Log in to Wilma", body: url.pathname === "/done" ? "" : buttons(url.searchParams.get("to") ?? "/held") });
      // Browsers keep no page that says "no-store" for their Back button, or only some do
      if (url.searchParams.has("keep")) answer.headers.delete("Cache-Control");
      void answer.text().then((html) => res.writeHead(200, Object.fromEntries(answer.headers)).end(html));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    await use(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    server.closeAllConnections();
    server.close();
  },
});
// Only the whole Chromium keeps a page for the Back button, and Playwright turns that off
test.use({
  channel: process.env.E2E_CHROMIUM_PATH ? undefined : "chromium",
  launchOptions: [async ({ launchOptions }, use) => use({ ...launchOptions, ignoreDefaultArgs: ["--disable-back-forward-cache"] }), { scope: "worker" }],
});

/** Tells the page that a form was sent, without sending it: a browser asks nothing of a page whose answer is on its way. */
const sent = (page: Page, button: string) =>
  page.evaluate((selector) => {
    const submitter = document.querySelector<HTMLButtonElement>(selector)!;
    submitter.focus();
    submitter.form!.dispatchEvent(new SubmitEvent("submit", { submitter, bubbles: true, cancelable: true }));
  }, button);

/** What a screen reader finds: each thing's role and name. */
async function heard(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const { nodes } = await cdp.send("Accessibility.getFullAXTree");
  await cdp.detach();
  return nodes.filter((n) => !n.ignored).map((n) => ({ role: n.role?.value as string, name: n.name?.value as string, is: Object.fromEntries((n.properties ?? []).map((p) => [p.name, p.value.value as unknown])) }));
}
/** How many times it says this. */
const says = async (page: Page, words: string) => (await heard(page)).filter((n) => n.role === "StaticText" && n.name === words).length;

/** Opens a page whose time stands still until the test moves it: by itself, Playwright's clock goes on. */
async function stopped(page: Page, url: string) {
  await page.clock.install({ time: 0 });
  await page.goto(url);
  await page.clock.pauseAt(3_600_000);
}

/** The contrast between a button's words and the button, as WCAG counts it. */
const contrast = (page: Page) =>
  page.evaluate(() => {
    const light = (color: string) => {
      const [r, g, b] = color.match(/[\d.]+/g)!.map((c) => Number(c) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
    };
    const words = document.querySelector(".busy")!;
    const [a, b] = [light(getComputedStyle(words).color), light(getComputedStyle(words.parentElement!).backgroundColor)] as const;
    return Math.max(a, b) / Math.min(a, b);
  });

for (const colorScheme of ["light", "dark"] as const) {
  test(`says that its answer is on its way, for everyone, when it's ${colorScheme}`, async ({ page, site }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: "no-preference" });
    const moving = () => page.evaluate(() => document.getAnimations().length);
    await page.goto(site);
    const button = page.locator("button.go");
    const size = await button.boundingBox();
    expect(await says(page, "Logging in…")).toBe(0);

    await sent(page, "button.go");
    await expect(page.locator(".busy")).toHaveText("Logging in…");
    await expect(page.locator(".was")).toHaveCSS("opacity", "0");
    expect(await button.boundingBox()).toEqual(size);
    await expect(button).toBeFocused();
    expect(await contrast(page)).toBeGreaterThan(4.5);
    // Read out once, from a status that was there before; the button keeps its name
    expect(await says(page, "Logging in…")).toBe(1);
    expect(await heard(page)).toContainEqual({ role: "button", name: "Log in", is: expect.objectContaining({ disabled: true, focused: true }) });
    expect(await heard(page)).toContainEqual({ role: "status", name: "", is: expect.objectContaining({ live: "polite", atomic: true }) });

    // Something turns, unless the person wants nothing to move
    expect(await moving()).toBe(1);
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await moving()).toBe(0);
    // Last, as it takes a while: after 8 seconds the page says more
    await expectAccessible(page);
  });
}

test("says after 8 seconds that it's still going on", async ({ page, site }) => {
  const still = "Still logging in. It's taking longer than usual.";
  await stopped(page, site);
  await sent(page, "button.go");
  await page.clock.runFor(7_999);
  expect(await says(page, still)).toBe(0);
  await page.clock.runFor(1);
  expect(await says(page, still)).toBe(1);
  expect(await says(page, "Logging in…")).toBe(0);
  expect((await page.getByText(still).boundingBox())!.width).toBeGreaterThan(100);
  await expect(page.locator(".busy")).toHaveText("Logging in…");
  // The check itself needs time to go on
  await page.clock.resume();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await expectAccessible(page);
  }
});

for (const [kind, words] of [["go", "Logging in…"], ["pick", "One moment…"], ["quiet", "One moment…"]] as const) {
  test(`has room for its words on a small phone with text twice as large: ${kind}`, async ({ page, site }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(site);
    // Fonts differ between systems: this is a wide one
    await page.addStyleTag({ content: `html { font-size: 200%; } body { font-family: Verdana, "DejaVu Sans"; }` });
    const button = page.locator(`button.${kind}`);
    const size = await button.boundingBox();
    await sent(page, `button.${kind}`);
    await expect(page.locator(".busy")).toHaveText(words);
    expect(await button.boundingBox()).toEqual(size);
    expect(await page.locator(".busy").evaluate((e) => [e.scrollWidth - e.clientWidth, e.scrollHeight - e.clientHeight])).toEqual([0, 0]);
    await expectAccessible(page);
  });
}

async function expectNormal(page: Page) {
  await expect(page.locator("button[aria-disabled]")).toHaveCount(0);
  expect(await page.locator("button.go").innerHTML()).toBe("Log in");
  expect(await page.getByRole("status").allTextContents()).toEqual(["", "", ""]);
}

test("says nothing later, once it's a button like any other again", async ({ page, site }) => {
  await stopped(page, site);
  await sent(page, "button.go");
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await expectNormal(page);
  await page.clock.runFor(9_000);
  await expectNormal(page);
});

test("comes back when the person stops the page", async ({ page, site }) => {
  const cdp = await page.context().newCDPSession(page);
  await page.goto(site);
  const held = page.waitForRequest(`${site}held`);
  await page.locator("button.go").click({ noWaitAfter: true });
  await held;
  await cdp.send("Page.stopLoading");
  await expectNormal(page);
});

for (const older of [false, true]) {
  test(older ? "comes back after 30 seconds in a browser that doesn't tell when it's stopped" : "never comes back by itself in one that does", async ({ page, site }) => {
    if (older) await page.addInitScript(() => Object.defineProperty(window, "navigation", { value: undefined }));
    await stopped(page, site);
    await sent(page, "button.go");
    await page.clock.runFor(29_999);
    await expect(page.locator("button.go[aria-disabled]")).toHaveCount(1);
    await page.clock.runFor(1);
    if (older) await expectNormal(page);
    else await expect(page.locator("button.go[aria-disabled]")).toHaveCount(1);
  });
}

test("comes back when the browser shows the page again as it was left", async ({ page, site }) => {
  await page.addInitScript(() => addEventListener("pageshow", (event) => Object.assign(window, { kept: event.persisted })));
  await page.goto(`${site}?keep&to=/done?keep`);
  await page.locator("button.go").click();
  await expect(page.getByRole("heading", { name: "Done" })).toBeVisible();
  // Playwright's own goBack waits for a page to load, and this one doesn't
  await page.evaluate(() => history.back());
  await page.waitForFunction(() => (window as { kept?: boolean }).kept);
  await expectNormal(page);
});

test("a Wilma login is sent once, however often its button is pressed", async ({ page, worker, wilma, chatApp, browserReports }) => {
  // Nothing can be asked of a page whose answer is on its way, so it tells by itself, after each press
  const told: { ignored: boolean; shows: string; says: string }[] = [];
  await page.exposeFunction("tell", (seen: (typeof told)[number]) => void told.push(seen));
  await page.addInitScript(() =>
    addEventListener("submit", (event) =>
      setTimeout(() =>
        (window as unknown as { tell(seen: object): void }).tell({
          ignored: event.defaultPrevented,
          shows: document.querySelector(".busy")?.textContent,
          says: document.querySelector("[role=status]")?.textContent,
        }),
      ),
    ),
  );
  const connection = await startConnect(page, worker, chatApp);
  await enterPin(page);
  await expect(page.getByLabel("City or school")).toBeVisible();
  // Back, and the button there works again
  await page.goBack();
  await enterPin(page);
  await pickSchool(page, "Helsingin kaupunki");
  await page.getByLabel("Username").fill(PARENT.username);
  await page.getByLabel("Wilma password").fill(PARENT.password);
  const { x, y } = (await page.getByRole("button", { name: "Log in" }).boundingBox())!;
  let release = () => {};
  wilma.held = new Promise((resolve) => (release = resolve));
  let posts = 0;
  page.on("request", (request) => request.method() === "POST" && posts++);
  told.length = 0;

  await expectBackInChatApp(page, worker, chatApp, connection, browserReports.documents, async () => {
    await page.mouse.click(x + 9, y + 9);
    await page.mouse.click(x + 9, y + 9);
    await page.keyboard.press("Enter");
    const busy = { shows: "Logging in…", says: "Logging in…" };
    await expect.poll(() => told).toEqual([{ ignored: false, ...busy }, { ignored: true, ...busy }, { ignored: true, ...busy }]);
    await expect.poll(() => wilma.requests.length).toBeGreaterThan(0);
    release();
  });
  expect(posts).toBe(1);
  expect(wilma.accepted).toHaveLength(1);
});

test("logs in without scripts as well", async ({ browser, worker, wilma, chatApp }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await startConnect(page, worker, chatApp);
  const press = (name: string) => page.getByRole("button", { name, exact: true }).click();
  await page.getByLabel("Your PIN").fill(TEST_PIN);
  await press("Allow");
  await page.getByLabel("City or school").fill("Helsingin kaupunki");
  await press("Next");
  await page.getByLabel("Username").fill(PARENT.username);
  await page.getByLabel("Wilma password").fill(PARENT.password);
  await press("Log in");
  await page.waitForURL(`${chatApp.appOrigin}/chat?connected=1`);
  expect(wilma.accepted).toHaveLength(1);
  await context.close();
});
