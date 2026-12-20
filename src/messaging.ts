/**
 * Answering a message and writing a new one, with Wilma's own forms.
 *
 * Wilma has two kinds of answer, and the message says which: an open
 * discussion's answer is seen by everyone on the thread, an ordinary
 * message's goes to its sender alone ("VS:"). The send tool reads the form
 * again and sends only the kind the user agreed to.
 *
 * A new message goes to recipients from Wilma's own lists for that child
 * (the recipient list, the class teacher and supervisors, "message all"
 * groups), named by their compose link's r_… parameters. Nothing else is
 * accepted, so a call can't point the form at another page. The send tool
 * prepares the form again and sends only when Wilma's form shows the
 * recipients the user saw.
 */
import type { MessageRecipient, WilmaClient } from "@wilm-ai/wilma-client/core";
import { NotOfferedError, composeToAll, prepareMessage, prepareReply, sendMessage, sendReply } from "@wilm-ai/wilma-client/write";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { WilmaAccess } from "./vendor/wilmai/agent-data.js";
import { json, textResult } from "./vendor/wilmai/mcp-tools.js";
import { NOTHING_SENT, sendOnce, writeError } from "./writes.js";

export interface MessageWrites {
  prepareReply: typeof prepareReply;
  sendReply: typeof sendReply;
  prepareMessage: typeof prepareMessage;
  sendMessage: typeof sendMessage;
}
const WRITES: MessageWrites = { prepareReply, sendReply, prepareMessage, sendMessage };

type Access = Pick<WilmaAccess, "selectStudents" | "client">;

const SEARCH_LIMIT = 25;

const studentArg = z.string().min(1).describe("The child: name or student number.");
const toArg = z
  .array(z.string().min(1).max(200))
  .min(1)
  .max(10)
  .describe('Recipients\' "to" values from wilma_message_recipients; several go in one message.');
const messageIdArg = z.number().int().positive().describe("The message id from wilma_list_messages.");
const modeArg = z
  .enum(["private", "discussion"])
  .describe("The kind of answer wilma_reply_form showed: private (to the sender only) or discussion (everyone on the thread).");

export const messageRecipientsSchema = z.object({
  student: studentArg,
  search: z.string().min(2).max(60).optional().describe("A name to find among everyone Wilma offers, such as other teachers or staff."),
});
export const messageFormSchema = z.object({ student: studentArg, to: toArg });
export const sendMessageSchema = z.object({
  student: studentArg,
  to: toArg,
  recipients: z.array(z.string()).min(1).describe("The recipients exactly as wilma_message_form showed them to the user."),
  subject: z.string().max(200).describe("The subject the user agreed to."),
  text: z.string().max(10_000).describe("The message, in the words the user agreed to."),
  collated_replies: z
    .boolean()
    .optional()
    .describe("Only when wilma_message_form showed collatedReplies: whether the recipients see each other's replies. Left out: as Wilma's form has it."),
});
export const replyFormSchema = z.object({ student: studentArg, message_id: messageIdArg });
export const sendReplySchema = z.object({
  student: studentArg,
  message_id: messageIdArg,
  mode: modeArg,
  text: z.string().max(10_000).describe("The answer, in the words the user agreed to."),
});

async function childClient(access: Access, student: string) {
  const [child] = await access.selectStudents(student);
  return { who: { studentNumber: child.studentNumber, name: child.name }, client: await access.client(child) };
}

/** A compose link's recipients: its r_… parameters, sorted ("r_teacher=456"); null when it has none. */
export function recipientKey(composePath: string): string | null {
  const params = [...new URL(composePath, "https://wilma.invalid").searchParams]
    .filter(([k]) => k.startsWith("r_"))
    .map(([k, v]) => `${k}=${v}`)
    .sort();
  return params.length ? params.join("&") : null;
}

interface Entry {
  to: string;
  name: string;
  kind: MessageRecipient["kind"];
  role?: string;
  group?: string;
  composePath: string;
  /** Wilma lists it as one of the child's own: a supervisor, a group, an own teacher, a guardian, the child. */
  own: boolean;
  /** Other names Wilma gives the same recipient ("Korhonen Sari (KOR)"), for searching. */
  aliases: string[];
}

/** Everyone Wilma offers this child's guardian to write to, once each, the child's own people first. */
async function recipientsOf(client: WilmaClient): Promise<Entry[]> {
  const [all, details] = await Promise.all([client.messages.recipients(), client.student.get()]);
  // The child's own teachers: the list behind its "all own teachers" group
  const ownGroup = all.find((r) => r.kind === "group" && /[?&]r_ownteachers=/.test(r.composePath))?.group;
  // The recipient list says what someone is, not whose: only the own-teachers list, the child and its guardians are the child's.
  // The child's other groups come from its front page (messageGroups).
  const isOwn = (r: MessageRecipient) =>
    r.kind === "teacher" || r.kind === "group" ? !!ownGroup && r.group === ownGroup : r.kind === "guardian" || r.kind === "student";
  const ranks: Partial<Record<MessageRecipient["kind"], number>> = { group: 0, teacher: 1, guardian: 2, student: 3 };
  const rank = (r: MessageRecipient) => ranks[r.kind] ?? 4;
  const ordered: { r: MessageRecipient; role?: string; own: boolean }[] = [
    ...details.supervisors.flatMap((s) => (s.recipient ? [{ r: s.recipient, role: s.role, own: true }] : [])),
    ...details.messageGroups.map((r) => ({ r, own: true })),
    ...all
      .filter(isOwn)
      .sort((a, b) => rank(a) - rank(b))
      .map((r) => ({ r, own: true })),
    ...all.filter((r) => !isOwn(r)).map((r) => ({ r, own: false })),
  ];
  const byKey = new Map<string, Entry>();
  for (const { r, role, own } of ordered) {
    const to = recipientKey(r.composePath);
    if (!to) continue;
    const known = byKey.get(to);
    if (known) {
      if (r.name !== known.name && !known.aliases.includes(r.name)) known.aliases.push(r.name);
      continue;
    }
    byKey.set(to, { to, name: r.name, kind: r.kind, ...(role ? { role } : { group: r.group }), composePath: r.composePath, own, aliases: [] });
  }
  const out = [...byKey.values()];
  return out;
}

const shown = ({ to, name, kind, role, group }: Entry) => ({ to, name, kind, ...(role ? { role } : {}), ...(group ? { group } : {}) });

export async function messageRecipientsWith(access: Access, args: z.infer<typeof messageRecipientsSchema>): Promise<CallToolResult> {
  const { who, client } = await childClient(access, args.student);
  const entries = await recipientsOf(client);
  if (!args.search) return json({ student: who, recipients: entries.filter((e) => e.own).map(shown) });
  const needle = args.search.trim().toLowerCase();
  const found = entries.filter((e) =>
    [e.name, ...e.aliases, e.role ?? e.group ?? ""].some((name) => name.toLowerCase().includes(needle)),
  );
  return json({
    student: who,
    recipients: found.slice(0, SEARCH_LIMIT).map(shown),
    ...(found.length > SEARCH_LIMIT ? { more: found.length - SEARCH_LIMIT } : {}),
  });
}

/** The compose link for `to`, from Wilma's own lists only; an answer refusing anything else. */
async function composeFor(client: WilmaClient, to: string[]): Promise<{ path: string } | { refused: CallToolResult }> {
  const entries = await recipientsOf(client);
  const paths: string[] = [];
  for (const key of to) {
    const entry = entries.find((e) => e.to === key);
    if (!entry) {
      return {
        refused: textResult(`"${key}" isn't in Wilma's recipient list for this child. ${NOTHING_SENT} Take "to" values from wilma_message_recipients.`, true),
      };
    }
    paths.push(entry.composePath);
  }
  return { path: composeToAll(paths) };
}

const sameNames = (a: string[], b: string[]) => {
  const norm = (list: string[]) => list.map((n) => n.replace(/\s+/g, " ").trim()).sort();
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
};

/** Who Wilma's form sends to. Changes nothing. */
export async function messageFormWith(
  access: Access,
  args: z.infer<typeof messageFormSchema>,
  writes: Pick<MessageWrites, "prepareMessage"> = WRITES,
): Promise<CallToolResult> {
  const { who, client } = await childClient(access, args.student);
  const compose = await composeFor(client, args.to);
  if ("refused" in compose) return compose.refused;
  try {
    const form = await writes.prepareMessage(client, { composePath: compose.path });
    return json({
      student: who,
      recipients: form.recipients,
      ...(form.collatedReplies === null || form.collatedReplies === undefined ? {} : { collatedReplies: form.collatedReplies }),
    });
  } catch (err) {
    if (err instanceof NotOfferedError) return textResult(err.message, true);
    throw err;
  }
}

export async function sendMessageWith(
  access: Access,
  args: z.infer<typeof sendMessageSchema>,
  writes: Pick<MessageWrites, "prepareMessage" | "sendMessage"> = WRITES,
): Promise<CallToolResult> {
  const subject = args.subject.trim();
  if (!subject || !args.text.trim()) return textResult(`A message needs a subject and text. ${NOTHING_SENT}`, true);
  const { who, client } = await childClient(access, args.student);
  const compose = await composeFor(client, args.to);
  if ("refused" in compose) return compose.refused;
  try {
    const form = await writes.prepareMessage(client, { composePath: compose.path });
    if (!sameNames(form.recipients, args.recipients)) {
      return textResult(
        `Wilma's form sends to ${form.recipients.join(", ") || "nobody it names"}, not ${args.recipients.join(", ")}. ${NOTHING_SENT} Show the user who it goes to.`,
        true,
      );
    }
    const box = form.collatedReplies ?? null;
    if (args.collated_replies !== undefined && box === null) {
      return textResult(`Wilma's form doesn't ask whether recipients see each other's replies. ${NOTHING_SENT} Send without collated_replies.`, true);
    }
    await sendOnce(() =>
      writes.sendMessage(client, form, {
        subject,
        text: args.text,
        ...(args.collated_replies !== undefined ? { collatedReplies: args.collated_replies } : {}),
      }),
    );
    return json({ student: who, done: true, recipients: form.recipients, subject });
  } catch (err) {
    const answer = writeError(
      err,
      "the message",
      "Ask the user to check sent messages in Wilma, or look with wilma_list_messages folder outbox, before sending again.",
    );
    if (answer) return answer;
    throw err;
  }
}

/** Which kind of answer Wilma offers, and to whom. Opening the message marks it read, as in Wilma. */
export async function replyFormWith(
  access: Access,
  args: z.infer<typeof replyFormSchema>,
  writes: Pick<MessageWrites, "prepareReply"> = WRITES,
): Promise<CallToolResult> {
  const { who, client } = await childClient(access, args.student);
  try {
    const form = await writes.prepareReply(client, args.message_id);
    return json({
      student: who,
      messageId: form.messageId,
      mode: form.mode,
      ...(form.subject ? { subject: form.subject } : {}),
      ...(form.recipients.length ? { recipients: form.recipients } : {}),
    });
  } catch (err) {
    if (err instanceof NotOfferedError) return textResult(err.message, true);
    throw err;
  }
}

export async function sendReplyWith(
  access: Access,
  args: z.infer<typeof sendReplySchema>,
  writes: Pick<MessageWrites, "prepareReply" | "sendReply"> = WRITES,
): Promise<CallToolResult> {
  if (!args.text.trim()) return textResult(`The answer is empty. ${NOTHING_SENT}`, true);
  const { who, client } = await childClient(access, args.student);
  try {
    const form = await writes.prepareReply(client, args.message_id);
    if (form.mode !== args.mode) {
      return textResult(
        form.mode === "discussion"
          ? `This message is an open discussion: an answer is seen by everyone on the thread, not only the sender. ${NOTHING_SENT} Tell the user before answering.`
          : `This message takes a private answer to its sender (${form.recipients.join(", ") || "the sender"}), not one to everyone on the thread. ${NOTHING_SENT} Tell the user before answering.`,
        true,
      );
    }
    await sendOnce(() => writes.sendReply(client, form, args.text));
    return json({
      student: who,
      done: true,
      messageId: form.messageId,
      mode: form.mode,
      ...(form.recipients.length ? { recipients: form.recipients } : {}),
    });
  } catch (err) {
    const answer = writeError(
      err,
      "the answer",
      "Ask the user to check the thread and sent messages in Wilma, or look with wilma_read_message and wilma_list_messages folder outbox, before answering again.",
    );
    if (answer) return answer;
    throw err;
  }
}
