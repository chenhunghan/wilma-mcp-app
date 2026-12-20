/** The suite's own watch: it must see a CSP violation, or every "no violations" check means nothing. */
import { expect, test } from "./support/fixtures.js";

test("the browser watch reports a CSP violation on a Worker page", async ({ page, worker, browserReports }) => {
  await page.goto(new URL("/", worker).href);
  // default-src 'none' blocks images: the page's CSP must refuse this one
  await page.evaluate(() => {
    const img = document.createElement("img");
    img.src = "/e2e-blocked.png";
    document.body.append(img);
  });
  await expect.poll(() => browserReports.violations.length).toBe(1);
  expect(browserReports.violations[0]).toMatchObject({ directive: "img-src", blocked: new URL("/e2e-blocked.png", worker).href });
  await expect.poll(() => browserReports.consoleErrors.some((e) => e.includes("Content Security Policy"))).toBe(true);
  // Seen as expected: the fixture's teardown checks the rest of the test was clean
  browserReports.violations.length = 0;
  browserReports.consoleErrors.length = 0;
});
