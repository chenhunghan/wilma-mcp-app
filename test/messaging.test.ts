import { SessionEndedError } from "@wilm-ai/wilma-client/core";
import { NotOfferedError, WriteRefusedError, WriteUnconfirmedError } from "@wilm-ai/wilma-client/write";
import { describe, expect, it, vi } from "vitest";
import {
  messageFormWith,
  messageRecipientsWith,
  recipientKey,
  replyFormWith,
  sendMessageWith,
  sendReplyWith,
  type MessageWrites,
} from "../src/messaging.js";

const P = "/!123/messages/compose";
const r = (name: string, group: string, kind: string, query: string, school: string | null = null) => ({
  name,
  group,
  school,
  kind,
  composePath: `${P}?${query}`,
});

const RECIPIENTS = [
  r("Aino Virtanen", "Opiskelija", "student", "r_student=123"),
  r("Matti Virtanen", "Huoltajat", "guardian", "r_guardian=77"),
  r("Kaikki", "Omat opettajat", "group", "r_ownteachers=123"),
  r("Korhonen Sari (KOR)", "Omat opettajat", "teacher", "r_teacher=456"),
  r("Laine Pekka (LAI)", "Omat opettajat", "teacher", "r_teacher=457"),
  // The same teacher again on the school's tab, and people who don't teach this child
  r("Korhonen Sari (KOR)", "Opettajat", "teacher", "r_teacher=456", "Kalevan koulu"),
  r("Nieminen Liisa (NIE)", "Opettajat", "teacher", "r_teacher=900", "Kalevan koulu"),
  r("Rehtori Mäkinen", "Henkilökunta", "staff", "r_personnel=5", "Kalevan koulu"),
  r("4A:n opettajat", "Opettajat", "group", "r_groupteachers=999", "Kalevan koulu"),
];

const DETAILS = {
  name: "Aino Virtanen",
  className: "4B",
  supervisors: [{ name: "Korhonen Sari", role: "Luokanvalvoja", recipient: r("Korhonen Sari", "Huollettavasi tiedot", "teacher", "r_teacher=456") }],
  messageGroups: [r("Viesti kaikille opettajille", "Huollettavasi tiedot", "group", "r_ownteachers=123")],
};

function messageForm(extra: Record<string, unknown> = {}) {
  return {
    kind: "message" as const,
    recipients: ["Korhonen Sari (KOR)"],
    form: { action: `${P}`, fields: [], selects: [], textareas: [], buttons: [], checkboxes: [] },
    subjectField: "Subject",
    bodyField: "BodyText",
    collatedReplies: null as boolean | null,
    ...extra,
  };
}

function replyForm(extra: Record<string, unknown> = {}) {
  return {
    kind: "reply" as const,
    messageId: 42,
    mode: "private" as "private" | "discussion",
    subject: "VS: Retki perjantaina",
    recipients: ["Korhonen Sari (KOR)"],
    form: { action: `${P}`, fields: [], selects: [], textareas: [], buttons: [], checkboxes: [] },
    bodyField: "BodyText",
    ...extra,
  };
}

function setup(opts: { message?: ReturnType<typeof messageForm>; reply?: ReturnType<typeof replyForm> } = {}) {
  const client = {
    messages: { recipients: vi.fn(async () => RECIPIENTS) },
    student: { get: vi.fn(async () => DETAILS) },
  };
  const access = {
    selectStudents: vi.fn(async () => [{ studentNumber: "123", name: "Aino Virtanen", account: 0 }]),
    client: vi.fn(async () => client),
  };
  const writes = {
    prepareReply: vi.fn(async () => opts.reply ?? replyForm()),
    sendReply: vi.fn(async () => undefined),
    prepareMessage: vi.fn(async () => opts.message ?? messageForm()),
    sendMessage: vi.fn(async () => undefined),
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { access: access as any, writes: writes as unknown as MessageWrites & Record<keyof MessageWrites, ReturnType<typeof vi.fn>> };
}

const text = (res: { content: unknown }) => (res.content as { text: string }[])[0].text;

describe("recipient keys", () => {
  it("are a compose link's recipient parameters only", () => {
    expect(recipientKey(`${P}?r_teacher=456`)).toBe("r_teacher=456");
    expect(recipientKey(`${P}?showrecipients=1&r_ownteachers=123`)).toBe("r_ownteachers=123");
    expect(recipientKey(`${P}?r_teacher=2&r_teacher=1`)).toBe("r_teacher=1&r_teacher=2");
  });
});

describe("message recipients", () => {
  it("lists the child's own people and groups, once each, without the whole school", async () => {
    const { access } = setup();
    const data = JSON.parse(text(await messageRecipientsWith(access, { student: "Aino" })));
    const keys = data.recipients.map((x: { to: string }) => x.to);
    expect(keys).toEqual(["r_teacher=456", "r_ownteachers=123", "r_teacher=457", "r_guardian=77", "r_student=123"]);
    expect(data.recipients[0]).toMatchObject({ name: "Korhonen Sari", role: "Luokanvalvoja", kind: "teacher" });
    expect(keys).not.toContain("r_teacher=900");
    expect(keys).not.toContain("r_personnel=5");
    // Another class's group on the school's tab: searchable, not the child's own
    expect(keys).not.toContain("r_groupteachers=999");
  });

  it("lists own teachers when Wilma offers no \"all own teachers\" recipient", async () => {
    const { access } = setup();
    const client = await access.client();
    client.messages.recipients.mockResolvedValueOnce(RECIPIENTS.filter((x) => !x.composePath.includes("r_ownteachers")));
    const data = JSON.parse(text(await messageRecipientsWith(access, { student: "Aino" })));
    const keys = data.recipients.map((x: { to: string }) => x.to);
    expect(keys).toContain("r_teacher=457");
    expect(keys).not.toContain("r_teacher=900");
  });

  it("finds the school's other groups by search", async () => {
    const { access } = setup();
    const data = JSON.parse(text(await messageRecipientsWith(access, { student: "Aino", search: "4A" })));
    expect(data.recipients.map((x: { to: string }) => x.to)).toEqual(["r_groupteachers=999"]);
  });

  it("searches everyone Wilma offers by name", async () => {
    const { access } = setup();
    const data = JSON.parse(text(await messageRecipientsWith(access, { student: "Aino", search: "mäkinen" })));
    expect(data.recipients).toEqual([{ to: "r_personnel=5", name: "Rehtori Mäkinen", kind: "staff", group: "Henkilökunta" }]);
  });

  it("finds a recipient by any name Wilma lists it under", async () => {
    const { access } = setup();
    const data = JSON.parse(text(await messageRecipientsWith(access, { student: "Aino", search: "Korhonen Sari (KOR)" })));
    expect(data.recipients.map((r: { to: string }) => r.to)).toEqual(["r_teacher=456"]);
  });
});

describe("new message form", () => {
  it("shows who Wilma's form sends to", async () => {
    const { access, writes } = setup({ message: messageForm({ collatedReplies: true, recipients: ["Korhonen Sari (KOR)", "Laine Pekka (LAI)"] }) });
    const data = JSON.parse(text(await messageFormWith(access, { student: "Aino", to: ["r_teacher=456", "r_teacher=457"] }, writes)));
    expect(data).toEqual({
      student: { studentNumber: "123", name: "Aino Virtanen" },
      recipients: ["Korhonen Sari (KOR)", "Laine Pekka (LAI)"],
      collatedReplies: true,
    });
    // Several recipients go in one compose link, as Wilma's own "message all" links do
    expect(writes.prepareMessage.mock.calls[0][1].composePath).toMatch(/r_teacher=456&r_teacher=457/);
  });

  it("refuses a recipient that isn't in Wilma's own list for this child", async () => {
    const { access, writes } = setup();
    const result = await messageFormWith(access, { student: "Aino", to: ["r_teacher=999"] }, writes);
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/r_teacher=999.*wilma_message_recipients/);
    expect(writes.prepareMessage).not.toHaveBeenCalled();
  });

  it("never takes a link or address as a recipient", async () => {
    const { access, writes } = setup();
    for (const to of ["https://evil.example/messages/compose?r_teacher=456", "/!999/messages/compose?r_teacher=456", "r_teacher=456&x=1"]) {
      const result = await messageFormWith(access, { student: "Aino", to: [to] }, writes);
      expect(result.isError, to).toBe(true);
    }
    expect(writes.prepareMessage).not.toHaveBeenCalled();
  });
});

describe("sending a new message", () => {
  const args = { student: "Aino", to: ["r_teacher=456"], recipients: ["Korhonen Sari (KOR)"], subject: "Retki", text: "Aino tulee mukaan." };

  it("sends once to the recipients the user saw", async () => {
    const { access, writes } = setup();
    const result = await sendMessageWith(access, args, writes);
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(text(result))).toMatchObject({ done: true, recipients: ["Korhonen Sari (KOR)"], subject: "Retki" });
    expect(writes.sendMessage).toHaveBeenCalledOnce();
    expect(writes.sendMessage.mock.calls[0][2]).toEqual({ subject: "Retki", text: "Aino tulee mukaan." });
  });

  it("refuses when Wilma's form now sends to someone else, without sending", async () => {
    const { access, writes } = setup({ message: messageForm({ recipients: ["Korhonen Sari (KOR)", "Laine Pekka (LAI)"] }) });
    const result = await sendMessageWith(access, args, writes);
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/Laine Pekka.*Nothing was sent/);
    expect(writes.sendMessage).not.toHaveBeenCalled();
  });

  it("refuses an empty subject or text", async () => {
    const { access, writes } = setup();
    expect((await sendMessageWith(access, { ...args, subject: "  " }, writes)).isError).toBe(true);
    expect((await sendMessageWith(access, { ...args, text: "\n" }, writes)).isError).toBe(true);
    expect(writes.sendMessage).not.toHaveBeenCalled();
  });

  it("sets whether recipients see each other's replies only where Wilma's form asks", async () => {
    const withBox = setup({ message: messageForm({ collatedReplies: true }) });
    await sendMessageWith(withBox.access, { ...args, collated_replies: false }, withBox.writes);
    expect(withBox.writes.sendMessage.mock.calls[0][2]).toMatchObject({ collatedReplies: false });

    const without = setup();
    const result = await sendMessageWith(without.access, { ...args, collated_replies: false }, without.writes);
    expect(result.isError).toBe(true);
    expect(without.writes.sendMessage).not.toHaveBeenCalled();
  });

  it.each([
    [new NotOfferedError("Wilma's message form has no subject field."), /Nothing was sent/],
    [new WriteRefusedError("Wilma didn't send the message: Virhe"), /refused it.*Nothing changed/],
    [new WriteUnconfirmedError("Wilma didn't show the message as sent."), /don't send it again.*sent messages/],
    [new SessionEndedError("Wilma ended the session; nothing was sent. Prepare it again."), /ended the session.*Nothing was sent/],
    // After the post: the read that confirms it failed.
    [new SessionEndedError(), /may have gone through: don't send it again.*outbox/],
    [new TypeError("fetch failed"), /may have gone through: don't send it again/],
  ])("says whether anything reached Wilma: %s", async (err, expected) => {
    const { access, writes } = setup();
    writes.sendMessage.mockRejectedValueOnce(err);
    const result = await sendMessageWith(access, args, writes);
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(expected);
    expect(writes.sendMessage).toHaveBeenCalledOnce();
  });
});

describe("reply form", () => {
  it("says whether the answer goes to the sender only or to everyone on the thread", async () => {
    const { access, writes } = setup({ reply: replyForm({ mode: "discussion", subject: null, recipients: [] }) });
    const data = JSON.parse(text(await replyFormWith(access, { student: "Aino", message_id: 42 }, writes)));
    expect(data).toEqual({ student: { studentNumber: "123", name: "Aino Virtanen" }, messageId: 42, mode: "discussion" });

    const priv = setup();
    const p = JSON.parse(text(await replyFormWith(priv.access, { student: "Aino", message_id: 42 }, priv.writes)));
    expect(p).toMatchObject({ mode: "private", subject: "VS: Retki perjantaina", recipients: ["Korhonen Sari (KOR)"] });
  });

  it("says plainly when Wilma offers no answer", async () => {
    const { access, writes } = setup();
    writes.prepareReply.mockRejectedValueOnce(new NotOfferedError("Wilma doesn't offer an answer to this message."));
    const result = await replyFormWith(access, { student: "Aino", message_id: 42 }, writes);
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/doesn't offer an answer/);
  });
});

describe("sending a reply", () => {
  const args = { student: "Aino", message_id: 42, mode: "private" as const, text: "Kiitos, tuomme lomakkeen maanantaina." };

  it("answers once, as the kind of answer the user agreed to", async () => {
    const { access, writes } = setup();
    const result = await sendReplyWith(access, args, writes);
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(text(result))).toMatchObject({ done: true, mode: "private", recipients: ["Korhonen Sari (KOR)"] });
    expect(writes.sendReply).toHaveBeenCalledOnce();
    expect(writes.sendReply.mock.calls[0][2]).toBe("Kiitos, tuomme lomakkeen maanantaina.");
  });

  it("refuses a private answer when the thread is an open discussion everyone sees", async () => {
    const { access, writes } = setup({ reply: replyForm({ mode: "discussion", subject: null, recipients: [] }) });
    const result = await sendReplyWith(access, args, writes);
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/everyone on the thread.*Nothing was sent/);
    expect(writes.sendReply).not.toHaveBeenCalled();
  });

  it("refuses empty text", async () => {
    const { access, writes } = setup();
    const result = await sendReplyWith(access, { ...args, text: "   " }, writes);
    expect(result.isError).toBe(true);
    expect(writes.prepareReply).not.toHaveBeenCalled();
    expect(writes.sendReply).not.toHaveBeenCalled();
  });

  it.each([
    [new WriteRefusedError("Wilma didn't send the answer: Virhe"), /refused it.*Nothing changed/],
    [new WriteUnconfirmedError("Wilma didn't show the answer as sent."), /don't send it again.*thread and sent messages.*outbox/],
    [new SessionEndedError("Wilma ended the session; nothing was sent. Prepare it again."), /ended the session.*Nothing was sent/],
    [new SessionEndedError(), /may have gone through: don't send it again.*outbox/],
    [new TypeError("fetch failed"), /may have gone through: don't send it again/],
  ])("says whether anything reached Wilma: %s", async (err, expected) => {
    const { access, writes } = setup();
    writes.sendReply.mockRejectedValueOnce(err);
    const result = await sendReplyWith(access, args, writes);
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(expected);
    expect(writes.sendReply).toHaveBeenCalledOnce();
  });
});
