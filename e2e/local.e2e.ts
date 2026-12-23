/** The command on the owner's own computer, from its sign-in link to its Settings page, in the browser. */
import { PARENT, TWO_STEP_PARENT, expect, test } from "./support/fixtures.js";
import { choosePin, enterCode, logInToWilma, openSettings, signInLink } from "./support/flows.js";

const PIN = "4821";

test("a link from the assistant: a PIN to choose, the Wilma login, and then an answer about school", async ({ page, context, local, browserReports }) => {
  browserReports.expectStatus(400);
  await page.goto(await signInLink(local.client));
  await choosePin(page, PIN, "1111");
  await expect(page.getByRole("alert").filter({ hasText: "The two PINs differ." })).toBeVisible();
  await choosePin(page, PIN);
  await logInToWilma(page, { ...PARENT, password: "wrong" });
  await expect(page.getByRole("alert").filter({ hasText: "Wilma didn't accept that username and password." })).toBeVisible();
  await logInToWilma(page, PARENT, "");
  await expect(page.getByRole("heading", { name: "Logged in to Wilma" })).toBeVisible();
  expect(await context.cookies(), "the finished sign-in's cookie").toEqual([]);

  const answer = await local.client.callTool({ name: "wilma_homework", arguments: { student: "Aino" } });
  expect(JSON.stringify(answer.content)).toContain("s. 42 teht. 1–4 (101)");

  // Now that a login is saved, the next link asks for the PIN first
  await page.goto(await signInLink(local.client));
  await expect(page.getByLabel("Wilma password")).toHaveCount(0);
  await page.getByLabel("PIN").fill(PIN);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByLabel("Wilma username")).toHaveValue(PARENT.username);
});

test("two-step verification, and Settings: log out of Wilma, forget the login", async ({ page, local, browserReports }) => {
  browserReports.expectStatus(400);
  await page.goto(await signInLink(local.client));
  await choosePin(page, PIN);
  await logInToWilma(page, TWO_STEP_PARENT);
  await enterCode(page, "000000");
  await expect(page.getByRole("alert").filter({ hasText: "Wilma didn't accept that code." })).toBeVisible();
  await enterCode(page, TWO_STEP_PARENT.otp!);
  await expect(page.getByRole("heading", { name: "Logged in to Wilma" })).toBeVisible();

  await openSettings(page, local.origin, PIN);
  await expect(page.getByText(TWO_STEP_PARENT.username)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Connected apps" })).toHaveCount(0);
  await page.getByRole("button", { name: "Log out of Wilma" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Logged out of Wilma." })).toBeVisible();
  await page.getByText("Forget the Wilma login").click();
  await page.getByLabel("Yes, delete it").check();
  await page.getByRole("button", { name: "Forget the login" }).click();
  await expect(page.getByText("No Wilma login is saved.")).toBeVisible();
  const answer = await local.client.callTool({ name: "wilma_homework", arguments: {} });
  expect(JSON.stringify(answer.content)).toContain("Nobody has logged in to Wilma on this server yet.");
});

test("a bulletin's link that leads into the home network isn't opened", async ({ page, local }) => {
  await page.goto(await signInLink(local.client));
  await choosePin(page, PIN);
  await logInToWilma(page, PARENT);
  await expect(page.getByRole("heading", { name: "Logged in to Wilma" })).toBeVisible();
  const { content } = await local.client.callTool({ name: "wilma_read_news", arguments: { id: 501, student: "Aino" } });
  const { news } = JSON.parse((content as { text: string }[])[0].text) as { news: { resources: { id: string; url: string }[] } };
  const router = news.resources.find((r) => r.url === "http://router.example.fi/admin.txt")!;
  const answer = await local.client.callTool({ name: "wilma_get_news_attachment", arguments: { news_id: 501, resource_id: router.id, student: "Aino" } });
  expect(answer).toMatchObject({ isError: true, content: [{ text: "router.example.fi isn't a public website, so this server doesn't open the link" }] });
});
