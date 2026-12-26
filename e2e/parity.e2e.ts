/**
 * The command on the owner's own computer answers like the deployed server:
 * the same tools, texts and results, and the same requests to Wilma. Each has
 * its own fake Wilma with the same two children, and gets the same calls.
 */
import type { Client } from "@modelcontextprotocol/client";
import type { Page } from "@playwright/test";
import { PARENT, expect, test } from "./support/fixtures.js";
import { AINO, day } from "./support/fake-school.js";
import type { FakeWilma } from "./support/fake-wilma.js";
import { choosePin, deleteWilmaLogin, enterPin, expectBackInChatApp, logInToWilma, openSettings, signInLink, startConnect } from "./support/flows.js";
import { connectClient } from "./support/oauth.js";
import { TEST_PIN } from "./support/worker.js";

type Call = [tool: string, args?: Record<string, unknown>];
const aino = { student: "Aino" };

const LEAVE = { ...aino, form: "Exemption from schoolwork", from: day(20), to: day(21), reason: "Matka", guardian: "Liisa Virtanen" };

/** Every tool, in an order that reads what an earlier call changed. */
const CALLS: Call[] = [
  ["wilma_account"],
  ["wilma_find_school", { query: "Tampere" }],
  ["wilma_find_school", { query: "Ei tällaista" }],
  ["wilma_summary"],
  ["wilma_summary", { ...aino, days: 30, since: "yesterday" }],
  ["wilma_schedule"],
  ["wilma_schedule", { student: AINO, from: day(0), to: day(13) }],
  ["wilma_schedule", { weekday: "to" }],
  ["wilma_homework", { limit: 5 }],
  ["wilma_upcoming_exams"],
  ["wilma_grades"],
  ["wilma_grades", { from: day(-60) }],
  ["wilma_lesson_notes", { days: 7 }],
  ["wilma_lesson_notes_summary"],
  ["wilma_gradebook"],
  ["wilma_contacts"],
  ["wilma_calendar", { from: day(0), to: day(20) }],
  ["wilma_list_printouts"],
  ["wilma_get_printout", { id: "7", ...aino }],
  ["wilma_list_messages"],
  ["wilma_list_messages", { folder: "appointments", limit: 3 }],
  ["wilma_read_message", { id: 601 }],
  ["wilma_read_message", { id: 602, ...aino }],
  ["wilma_list_news", { include_older: true }],
  ["wilma_read_news", { id: 501, ...aino }],
  ["wilma_read_news", { id: 502, ...aino }],
  // Wilma's own files, one Wilma hands to another site, and the other site's own: a file, a web page, a large file
  ...[1, 2, 3, 4, 5, 7].map((n): Call => ["wilma_get_news_attachment", { news_id: 501, resource_id: `resource-${n}`, ...aino }]),
  ["wilma_absence_form", aino],
  ["wilma_report_absence", { ...aino, date: day(0), reason: "83", text: "Kuumetta <38°> & yskää" }],
  ["wilma_applications", aino],
  ["wilma_leave_form", aino],
  ["wilma_apply_leave", { ...LEAVE, reason: "Matka isovanhempien luo\n& häät <3" }],
  ["wilma_applications", aino],
  ["wilma_reply_form", { ...aino, message_id: 601 }],
  ["wilma_send_reply", { ...aino, message_id: 601, mode: "discussion", text: "Kiitos! Äiti\n\nTulemme klo 9 & ajoissa." }],
  ["wilma_reply_form", { ...aino, message_id: 602 }],
  ["wilma_send_reply", { ...aino, message_id: 602, mode: "private", text: "Selvä <3" }],
  ["wilma_message_recipients", aino],
  ["wilma_message_recipients", { ...aino, search: "mäkinen" }],
  ["wilma_message_form", { ...aino, to: ["r_teacher=456", "r_teacher=457"] }],
  ["wilma_send_message", { ...aino, to: ["r_teacher=456", "r_teacher=457"], recipients: ["Korhonen Sari (KOR)", "Laine Pekka (LAI)"], subject: "Hammaslääkäri", text: "Aino tulee klo 10." }],
  ["wilma_list_messages", { folder: "outbox" }],
  ["wilma_invitation_slots", { ...aino, message_id: 603 }],
  ["wilma_answer_invitation", { ...aino, message_id: 603, action: "apply", slot_id: "31", start: `${day(10)} 14:00` }],
  ["wilma_answer_invitation", { ...aino, message_id: 603, action: "cancel", slot_id: "31", start: `${day(10)} 14:00` }],
  ["wilma_answer_invitation", { ...aino, message_id: 603, action: "decline" }],
  ["wilma_login"],
  ["wilma_logout"],
  // Logs in again by itself
  ["wilma_homework", aino],
];

/** What goes wrong reads the same too. */
const MISTAKES: Call[] = [
  ["wilma_absence_form", { student: "Eetu" }],
  ["wilma_applications", { student: "Eetu" }],
  ["wilma_leave_form", { student: "Eetu" }],
  // The second one that day; for a school without the page; with a guardian and an argument that the form doesn't have
  ["wilma_apply_leave", LEAVE],
  ["wilma_apply_leave", { ...LEAVE, student: "Eetu" }],
  ["wilma_apply_leave", { ...LEAVE, guardian: "Pekka Virtanen" }],
  ["wilma_apply_leave", { ...LEAVE, details: "Kaksi matkaa" }],
  ["wilma_report_absence", { ...aino, date: day(3), reason: "83" }],
  ["wilma_answer_invitation", { ...aino, message_id: 603, action: "apply", slot_id: "32", start: `${day(10)} 15:00` }],
  // A link in a bulletin to a file that's gone
  ["wilma_get_news_attachment", { news_id: 501, resource_id: "resource-6", ...aino }],
  ["wilma_homework", { student: "Kukaan" }],
  ["wilma_homework", { limit: 0 }],
  ["wilma_schedule", { from: "2026-02-30" }],
  ["wilma_read_message", { id: 666, ...aino }],
  ["wilma_read_news", { id: 9, ...aino }],
  ["wilma_no_such_tool"],
];

/** The same pages in Finnish, for a child who hasn't applied yet. The form has another number then. */
const eetu = { student: "Eetu" };
const FINNISH_LEAVE = { ...LEAVE, form: "Lyhytaikainen poissaolo koulutyöstä" };
const IN_FINNISH: Call[] = [
  ["wilma_applications", eetu],
  ["wilma_leave_form", eetu],
  // Shown in English before
  ["wilma_apply_leave", { ...LEAVE, ...eetu }],
  ["wilma_applications", eetu],
];
const FINNISH_MISTAKES: Call[] = [
  // Aino's was sent in English
  ["wilma_apply_leave", FINNISH_LEAVE],
  ["wilma_apply_leave", { ...LEAVE, ...eetu, form: "Hakemus iltapäivätoimintaan" }],
];

interface Side {
  client: Client;
  wilma: FakeWilma;
  origin: string;
}

/** Any two servers differ in their address and their links' random part, and two calls in the second they came. */
const same = (value: unknown, { origin }: Side): unknown =>
  JSON.parse(
    JSON.stringify(value ?? null)
      .replaceAll(origin, "https://server.example")
      .replace(/signin\?t=[\w.-]+/g, "signin?t=LINK")
      .replace(/( at |looked_after \\")\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+0[23]:00/g, "$1SENT")
      .replace(/(generatedAt\\":\\")[^\\]+/g, "$1NOW"),
  );

async function answer({ client }: Side, [name, args = {}]: Call): Promise<unknown> {
  // An unknown tool or a wrong argument may be a protocol error instead of an answer
  return client.callTool({ name, arguments: args }).catch((err: Error) => ({ error: err.message }));
}

/** What reached Wilma, with the headers this project sets. Requests made at the same time arrive in any order. */
const requests = ({ wilma }: Side) =>
  wilma.requests
    .map(({ method, host, path, headers }) => {
      const set = ["content-type", "cookie", "referer", "user-agent", "x-requested-with"].map((name) => headers[name] ?? "");
      // Node says that it accepts anything, Cloudflare leaves that out
      return [`${method} ${host}${path}`, headers["accept"] ?? "*/*", ...set].join(" | ").replace(/sid-\d+/g, "sid");
    })
    .sort();

async function logIn(page: Page, side: Side, first: (page: Page) => Promise<void>): Promise<void> {
  await page.goto(await signInLink(side.client));
  await first(page);
  await logInToWilma(page, PARENT);
  await expect(page.getByRole("heading", { name: "Done, you're logged in" })).toBeVisible();
}

test("the local command and the deployed server answer the same", async ({ page, worker, wilma, chatApp, local, browserReports }) => {
  test.setTimeout(180_000);
  // Connecting an app includes the Wilma login: forget it, so both start without one
  const connection = await startConnect(page, worker, chatApp);
  await enterPin(page);
  const { access_token } = await expectBackInChatApp(page, worker, chatApp, connection, browserReports.documents, () => logInToWilma(page, PARENT));
  await openSettings(page, worker.origin, TEST_PIN);
  await deleteWilmaLogin(page);
  wilma.requests.length = 0;

  const deployed: Side = { client: await connectClient(worker, access_token), wilma, origin: worker.origin };
  const sides = [deployed, local] as const;
  const compare = async (what: string, get: (side: Side) => Promise<unknown>) => {
    const [there, here] = await Promise.all(sides.map(async (side) => same(await get(side), side)));
    expect(here, what).toEqual(there);
    return there;
  };

  expect(await compare("protocol", async (s) => s.client.getNegotiatedProtocolVersion())).toBe("2026-07-28");
  await compare("name and version", async (s) => s.client.getServerVersion());
  await compare("instructions", async (s) => s.client.getInstructions());
  await compare("capabilities", async (s) => s.client.getServerCapabilities());
  const { tools } = (await compare("tools", (s) => s.client.listTools())) as { tools: { name: string }[] };
  expect(tools.map((t) => t.name).filter((name) => !CALLS.some((c) => c[0] === name)), "tools without a call here").toEqual([]);

  // Before anyone has logged in to Wilma
  for (const call of [["wilma_account"], ["wilma_summary"], ["wilma_logout"]] as Call[]) await compare(`${call[0]} before the login`, (s) => answer(s, call));

  // An assistant that only knows the old protocol
  const older: Side = { ...deployed, client: await connectClient(worker, access_token, "legacy") };
  expect(older.client.getNegotiatedProtocolVersion()).toBe("2025-11-25");
  expect(await answer(older, ["wilma_account"])).toHaveProperty("content", ((await answer(deployed, ["wilma_account"])) as { content: unknown }).content);

  // The deployed server's owner has a PIN from the start; the local one chooses it here
  await logIn(page, deployed, async () => undefined);
  await logIn(page, local, (p) => choosePin(p, "1234"));

  for (const [calls, wrong] of [[CALLS, false], [MISTAKES, true], [IN_FINNISH, false], [FINNISH_MISTAKES, true]] as const) {
    if (calls === IN_FINNISH) for (const { wilma } of sides) Object.assign(wilma.school, { applicationsInFinnish: true, withoutApplications: null });
    for (const call of calls) {
      const result = (await compare(JSON.stringify(call), (s) => answer(s, call))) as { isError?: boolean; error?: string };
      // So that two servers failing the same way don't pass for the same answer
      expect(Boolean(result.isError || result.error), `${JSON.stringify(call)} answered ${JSON.stringify(result)}`).toBe(wrong);
    }
  }

  // A session Wilma ended: both log in again
  for (const { wilma } of sides) wilma.endSessions();
  await compare("after Wilma ended the session", (s) => answer(s, ["wilma_gradebook", aino]));

  expect(local.wilma.school.sent, "forms sent to Wilma").toEqual(deployed.wilma.school.sent);
  expect(requests(local), "requests to Wilma").toEqual(requests(deployed));
});
