/**
 * Each test gets its own Worker (fresh storage), fake Wilma and fake chat
 * app, and browser contexts that record CSP violations and console errors.
 * `local` is the command on the owner's own computer, with a fake Wilma of its
 * own. A test fails when a browser context reported any, or when a server
 * fetched anything but the fake Wilma.
 */
import { test as base, expect, type BrowserContext } from "@playwright/test";
import { startFakeClient, type FakeClient } from "./fake-client.js";
import { FakeWilma, type FakeAccount } from "./fake-wilma.js";
import { watchBrowser } from "./browser.js";
import { startLocal } from "./local.js";
import { startWorker, type LocalWorker } from "./worker.js";

export const PARENT: FakeAccount = { username: "parent@example.fi", password: "correct horse" };
export const TWO_STEP_PARENT: FakeAccount = { username: "careful@example.fi", password: "battery staple", otp: "314159" };

type Reports = Awaited<ReturnType<typeof watchBrowser>>;

type Local = Awaited<ReturnType<typeof startLocal>> & { wilma: FakeWilma };

interface Fixtures {
  wilma: FakeWilma;
  server: LocalWorker;
  /** Its address */
  worker: URL;
  chatApp: FakeClient;
  local: Local;
  /** The default context's reports */
  browserReports: Reports;
  /** Another browser (no cookies), watched like the first */
  otherBrowser: () => Promise<{ context: BrowserContext; reports: Reports }>;
}

function expectClean(reports: Reports, which: string): void {
  expect(reports.violations, `CSP violations in ${which}`).toEqual([]);
  expect(reports.consoleErrors, `console errors in ${which}`).toEqual([]);
}

export const test = base.extend<Fixtures>({
  wilma: async ({}, use) => {
    const wilma = new FakeWilma([PARENT, TWO_STEP_PARENT]);
    await use(wilma);
    expect(wilma.strayRequests, "Worker fetches that didn't go to the fake Wilma").toEqual([]);
  },
  server: async ({ wilma }, use) => {
    const server = await startWorker(wilma.fetch);
    await use(server);
    await server.dispose();
  },
  worker: async ({ server }, use) => use(server.url),
  local: async ({}, use) => {
    const wilma = new FakeWilma([PARENT, TWO_STEP_PARENT]);
    const local = await startLocal(wilma.fetch);
    await use({ ...local, wilma });
    await local.dispose();
    expect(wilma.strayRequests, "requests of the local command that didn't go to the fake Wilma").toEqual([]);
  },
  chatApp: async ({}, use) => {
    const client = await startFakeClient();
    await use(client);
    await client.close();
  },
  browserReports: [
    async ({ context }, use) => {
      const reports = await watchBrowser(context);
      await use(reports);
      expectClean(reports, "the browser");
    },
    { auto: true },
  ],
  otherBrowser: async ({ browser }, use) => {
    const opened: { context: BrowserContext; reports: Reports }[] = [];
    await use(async () => {
      const context = await browser.newContext();
      const entry = { context, reports: await watchBrowser(context) };
      opened.push(entry);
      return entry;
    });
    for (const { context, reports } of opened) {
      expectClean(reports, "the other browser");
      await context.close();
    }
  },
});

export { expect };
