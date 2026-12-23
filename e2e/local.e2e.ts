/** The command on the owner's own computer, from its sign-in link to its Settings page, in the browser. */
import { PARENT, TWO_STEP_PARENT, expect, test } from "./support/fixtures.js";
import { choosePin, deleteWilmaLogin, enterCode, enterWilmaLogin, logInToWilma, openSettings, signInLink } from "./support/flows.js";

const PIN = "4821";

test("a link from the assistant: a PIN to choose, the Wilma login, and then an answer about school", async ({ page, context, local, browserReports }) => {
  browserReports.expectStatus(400);
  await page.goto(await signInLink(local.client));
  await choosePin(page, PIN, "1111");
  await expect(page.getByRole("alert").filter({ hasText: "Those two weren't the same." })).toBeVisible();
  await choosePin(page, PIN);
  await logInToWilma(page, { ...PARENT, password: "wrong" });
  await expect(page.getByRole("alert").filter({ hasText: "Wilma didn't accept that." })).toBeVisible();
  await enterWilmaLogin(page, PARENT);
  await expect(page.getByRole("heading", { name: "Done, you're logged in" })).toBeVisible();
  expect(await context.cookies(), "the finished sign-in's cookie").toEqual([]);

  const answer = await local.client.callTool({ name: "wilma_homework", arguments: { student: "Aino" } });
  expect(JSON.stringify(answer.content)).toContain("s. 42 teht. 1–4 (101)");

  // Now that a login is saved, the next link asks for the PIN first
  await page.goto(await signInLink(local.client));
  await expect(page.getByLabel("Wilma password")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Enter your PIN" })).toBeVisible();
  await page.getByLabel("Your PIN").fill(PIN);
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByLabel("Username")).toHaveValue(PARENT.username);
});

test("two-step verification, and Settings: log out of Wilma, forget the login", async ({ page, local, browserReports }) => {
  browserReports.expectStatus(400);
  await page.goto(await signInLink(local.client));
  await choosePin(page, PIN);
  await logInToWilma(page, TWO_STEP_PARENT);
  await enterCode(page, "000000");
  await expect(page.getByRole("alert").filter({ hasText: "That code didn't work." })).toBeVisible();
  await enterCode(page, TWO_STEP_PARENT.otp!);
  await expect(page.getByRole("heading", { name: "Done, you're logged in" })).toBeVisible();

  await openSettings(page, local.origin, PIN);
  await expect(page.getByRole("link", { name: /Assistants/ })).toHaveCount(0);
  await page.getByRole("link", { name: /Wilma login/ }).click();
  await expect(page.getByText(TWO_STEP_PARENT.username)).toBeVisible();
  await page.getByRole("button", { name: /Log out for now/ }).click();
  await expect(page.getByRole("heading", { name: "You can use Wilma in the browser now" })).toBeVisible();
  await page.getByRole("link", { name: "Back to Settings" }).click();
  await deleteWilmaLogin(page);
  const answer = await local.client.callTool({ name: "wilma_homework", arguments: {} });
  expect(JSON.stringify(answer.content)).toContain("Nobody has logged in to Wilma on this server yet.");
});

test("a bulletin's link that leads into the home network isn't opened", async ({ page, local }) => {
  await page.goto(await signInLink(local.client));
  await choosePin(page, PIN);
  await logInToWilma(page, PARENT);
  await expect(page.getByRole("heading", { name: "Done, you're logged in" })).toBeVisible();
  const { content } = await local.client.callTool({ name: "wilma_read_news", arguments: { id: 501, student: "Aino" } });
  const { news } = JSON.parse((content as { text: string }[])[0].text) as { news: { resources: { id: string; url: string }[] } };
  const router = news.resources.find((r) => r.url === "http://router.example.fi/admin.txt")!;
  const answer = await local.client.callTool({ name: "wilma_get_news_attachment", arguments: { news_id: 501, resource_id: router.id, student: "Aino" } });
  expect(answer).toMatchObject({ isError: true, content: [{ text: "router.example.fi isn't a public website, so this server doesn't open the link" }] });
});
