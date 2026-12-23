/** The steps a person takes on the sign-in pages, shared by the scenarios. */
import type { Client } from "@modelcontextprotocol/client";
import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { expectAccessible } from "./accessible.js";
import type { FakeClient } from "./fake-client.js";
import type { SeenDocument } from "./browser.js";
import type { FakeAccount } from "./fake-wilma.js";
import { authorizeUrl, exchangeCode, registerClient } from "./oauth.js";
import { TEST_PIN } from "./worker.js";

export async function enterPin(page: Page, pin = TEST_PIN): Promise<void> {
  await expect(page.getByRole("heading", { name: "Let an app on this computer read your Wilma?" })).toBeVisible();
  await expectAccessible(page);
  await page.getByLabel("Your PIN").fill(pin);
  await page.getByRole("button", { name: "Allow" }).click();
}

/**
 * The school is picked by its name from the field's datalist (a browser's
 * native list can't be clicked by automation; picking an option puts its
 * value in the field, which is what this does).
 */
export async function pickSchool(page: Page, school: string): Promise<void> {
  await expect(page.getByRole("heading", { name: "Where is the school?" })).toBeVisible();
  await expectAccessible(page);
  const field = page.getByLabel("City or school");
  const list = await field.getAttribute("list");
  await expect(page.locator(`datalist#${list} option[value="${school}"]`)).toHaveCount(1);
  await field.fill(school);
  await page.getByRole("button", { name: "Next" }).click();
}

/** The school, then its Wilma's login. */
export async function logInToWilma(page: Page, account: FakeAccount, school = "Helsingin kaupunki"): Promise<void> {
  await pickSchool(page, school);
  await expect(page.getByText(school)).toBeVisible();
  await enterWilmaLogin(page, account);
}

/** On the page for a school's Wilma, also again after a wrong password */
export async function enterWilmaLogin(page: Page, account: FakeAccount): Promise<void> {
  await expect(page.getByRole("heading", { name: "Log in to Wilma" })).toBeVisible();
  await expectAccessible(page);
  await page.getByLabel("Username").fill(account.username);
  await page.getByLabel("Wilma password").fill(account.password);
  await page.getByRole("button", { name: "Log in" }).click();
}

export async function enterCode(page: Page, code: string): Promise<void> {
  await expect(page.getByRole("heading", { name: "Enter the code from your phone" })).toBeVisible();
  await expectAccessible(page);
  await page.getByLabel("6 digits").fill(code);
  await page.getByRole("button", { name: "Next" }).click();
}

/** The page that the local command shows once, before anything else */
export async function choosePin(page: Page, pin: string, again = pin): Promise<void> {
  await expect(page.getByRole("heading", { name: "Choose a PIN" })).toBeVisible();
  await expectAccessible(page);
  await page.getByLabel("New PIN").fill(pin);
  await page.getByLabel("The same PIN again").fill(again);
  await page.getByRole("button", { name: "Next" }).click();
}

/** A one-time sign-in link, as the assistant gets it to pass on */
export async function signInLink(client: Client): Promise<string> {
  const { content } = await client.callTool({ name: "wilma_login", arguments: {} });
  const link = /^http:\/\/127\.0\.0\.1:\d+\/signin\?t=\S+$/m.exec((content as { text: string }[])[0].text)?.[0];
  expect(link, "a sign-in link in wilma_login's answer").toBeDefined();
  return link!;
}

export async function openSettings(page: Page, origin: string, pin: string): Promise<void> {
  await page.goto(`${origin}/settings`);
  await page.getByLabel("Your PIN").fill(pin);
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expectAccessible(page);
}

/** From the list in Settings */
export async function deleteWilmaLogin(page: Page): Promise<void> {
  await page.getByRole("link", { name: /Wilma login/ }).click();
  await page.getByRole("link", { name: "Delete it" }).click();
  await expectAccessible(page);
  await page.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("heading", { name: "Your Wilma login is deleted" })).toBeVisible();
}

export interface Connection {
  clientId: string;
  state: string;
  verifier: string;
}

/** Registers the fake chat app and opens its authorize URL (PKCE). */
export async function startConnect(page: Page, worker: URL, chatApp: FakeClient): Promise<Connection> {
  const clientId = await registerClient(worker, chatApp.redirectUri);
  const auth = authorizeUrl(worker, clientId, chatApp.redirectUri);
  await page.goto(auth.url.href);
  return { clientId, state: auth.state, verifier: auth.verifier };
}

/**
 * After the last step: the Worker answers the form post with the Done
 * page (200, meta refresh), never a redirect; the browser follows the refresh
 * to the app's callback, which redirects again to the app. Returns the tokens
 * the app gets for the code.
 */
export async function expectBackInChatApp(
  page: Page,
  worker: URL,
  chatApp: FakeClient,
  connection: Connection,
  documents: SeenDocument[],
  submit: () => Promise<void>,
) {
  const finalPost = page.waitForResponse((r) => r.url() === new URL("/authorize", worker).href && r.request().method() === "POST");
  await submit();
  expect((await finalPost).status(), "the last step answers with a page, not a redirect").toBe(200);
  const appUrl = `${chatApp.appOrigin}/chat?connected=1`;
  await page.waitForURL(appUrl);
  // The Done page, then the app's page: the callback's redirect left no document
  await expect.poll(() => documents.at(-1)?.url).toBe(appUrl);
  const [connected, app] = documents.slice(-2);
  expect(connected).toEqual({
    url: new URL("/authorize", worker).href,
    heading: "Done",
    refresh: expect.stringMatching(/^0;url=http:\/\/localhost:\d+\/oauth\/callback\?code=/),
  });
  expect(app).toMatchObject({ url: appUrl, heading: "Back in the chat app" });
  await expect(page.getByRole("heading", { name: "Back in the chat app" })).toBeVisible();
  const callback = chatApp.callbacks.at(-1)!;
  expect(callback.get("state")).toBe(connection.state);
  const tokens = await exchangeCode(worker, connection.clientId, chatApp.redirectUri, callback.get("code")!, connection.verifier);
  expect(tokens.token_type.toLowerCase()).toBe("bearer");
  expect(tokens.access_token).toBeTruthy();
  return tokens;
}
