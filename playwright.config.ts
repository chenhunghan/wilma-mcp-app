import { defineConfig, devices } from "@playwright/test";

/**
 * Browser tests of the sign-in pages: the Worker in Miniflare, a fake Wilma, a
 * fake chat app, Chromium. `npm run test:e2e`. E2E_CHROMIUM_PATH runs another
 * Chromium build where Playwright's own can't be installed.
 */
export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.e2e.ts",
  globalSetup: "./e2e/global-setup.ts",
  timeout: 60_000,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  expect: { timeout: 10_000 },
  use: {
    trace: "retain-on-failure",
    // A blocked navigation fails in seconds, not at the test timeout
    navigationTimeout: 15_000,
    actionTimeout: 10_000,
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        ...(process.env.E2E_CHROMIUM_PATH && {
          launchOptions: { executablePath: process.env.E2E_CHROMIUM_PATH, args: ["--no-sandbox"] },
        }),
      },
    },
  ],
});
