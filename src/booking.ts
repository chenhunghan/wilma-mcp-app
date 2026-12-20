/**
 * Answering an event invitation (a parents' evening, a learning discussion):
 * sign up for a time slot, cancel that sign-up, say the family won't attend,
 * or take that back. The only tool here that changes something in Wilma.
 *
 * The writes are @wilm-ai/wilma-client/write's: each reads the invitation,
 * posts Wilma's own form once and reads the invitation back. This file checks
 * first that the call names the time the user agreed to (so an app's approval
 * prompt shows a real time, not just a slot id), says plainly when nothing was
 * sent, and never sends twice.
 */
import { finnishParts, slotState, type WilmaClient } from "@wilm-ai/wilma-client/core";
import {
  NotOfferedError,
  WriteRefusedError,
  WriteUnconfirmedError,
  answerInvitation,
  declineInvitation,
} from "@wilm-ai/wilma-client/write";
import { SessionEndedError } from "@wilm-ai/wilma-client/core";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { WilmaAccess } from "./vendor/wilmai/agent-data.js";
import { json, textResult } from "./vendor/wilmai/mcp-tools.js";

/** Answers per hour for the whole server: a family answers a few invitations a term. */
export const ANSWERS_PER_HOUR = 20;

export const ACTIONS = ["apply", "cancel", "decline", "undo-decline"] as const;
export type InvitationAction = (typeof ACTIONS)[number];

const TIME = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/;

export const answerInvitationSchema = z.object({
  student: z.string().min(1).describe("The child the invitation is for: name or student number."),
  message_id: z.number().int().positive().describe("The invitation's message id."),
  action: z
    .enum(ACTIONS)
    .describe("apply: sign up for slot_id. cancel: cancel the sign-up for slot_id. decline: the family won't attend. undo-decline: take that back."),
  slot_id: z.string().min(1).optional().describe("With apply and cancel: the slot's id from wilma_invitation_slots."),
  start: z
    .string()
    .regex(TIME)
    .optional()
    .describe('With apply and cancel: the slot\'s start as Finnish time, "YYYY-MM-DD HH:MM". It must match Wilma\'s.'),
  persons: z.number().int().min(1).max(10).optional().describe("With apply, when the invitation asks how many come. Default 1."),
});
export type AnswerInvitationArgs = z.infer<typeof answerInvitationSchema>;

/** The writes, replaceable in tests. */
export interface InvitationWrites {
  answer: typeof answerInvitation;
  decline: typeof declineInvitation;
}
const WRITES: InvitationWrites = { answer: answerInvitation, decline: declineInvitation };

/** "YYYY-MM-DD HH:MM" in Finnish time. */
export function finnishMinute(date: Date): string {
  const p = finnishParts(date);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${two(p.month)}-${two(p.day)} ${two(p.hour)}:${two(p.minute)}`;
}

type Slot = NonNullable<Awaited<ReturnType<WilmaClient["messages"]["get"]>>["invitation"]>["slots"][number];

function slotSummary(slot: Slot) {
  return {
    id: slot.id,
    start: slot.start ? finnishMinute(slot.start) : null,
    end: slot.end ? finnishMinute(slot.end) : null,
    ...(slot.subject ? { subject: slot.subject } : {}),
    ...(slot.info ? { info: slot.info } : {}),
  };
}

const NOTHING_SENT = "Nothing was sent to Wilma.";

/** Why a slot can't take this action now, as advice for the assistant; null when it can. */
function blocked(action: "apply" | "cancel", state: string, slot: Slot): string | null {
  if (action === "apply") {
    switch (state) {
      case "open":
        return null;
      case "taken":
        return "The family already has another time in this invitation. To change it, cancel that time first (only if the user asked to change), then sign up again.";
      case "chosen-by-other":
        return `Another guardian already chose this time for the family${slot.selectedByOther ? ` (${slot.selectedByOther})` : ""}.`;
      case "full":
        return "This time is full.";
      case "not-yet":
        return `Sign-up for this time hasn't opened yet${slot.enrollStart ? ` (opens ${finnishMinute(slot.enrollStart)})` : ""}.`;
      case "closed":
        return "Sign-up for this time has closed.";
      default:
        return `Wilma doesn't offer signing up for this time (${state}).`;
    }
  }
  switch (state) {
    case "chosen":
      return null;
    case "chosen-locked":
      return "It's too late to cancel this time in Wilma; the user has to contact the teacher.";
    case "chosen-by-other":
      return "Another guardian made this sign-up; cancel it in Wilma as that guardian.";
    default:
      return "The family isn't signed up for this time, so there's nothing to cancel.";
  }
}

/** Turns the write errors into answers that say whether anything reached Wilma. */
function writeError(err: unknown): CallToolResult | null {
  if (err instanceof NotOfferedError) return textResult(`${err.message} ${NOTHING_SENT}`, true);
  if (err instanceof WriteRefusedError) return textResult(`Wilma refused it: ${err.message} Nothing changed.`, true);
  if (err instanceof WriteUnconfirmedError) {
    return textResult(
      `${err.message} It may have gone through: don't send it again. Ask the user to check the invitation in Wilma, or look again with wilma_invitation_slots.`,
      true,
    );
  }
  if (err instanceof SessionEndedError) {
    return textResult(
      `Wilma ended the session before the answer could be sent. ${NOTHING_SENT} Calling this again logs in again and sends it once, if the user still wants it.`,
      true,
    );
  }
  return null;
}

export const invitationSlotsSchema = z.object({
  student: z.string().min(1).describe("The child the invitation is for: name or student number."),
  message_id: z.number().int().positive().describe("The invitation's message id, from wilma_list_messages folder appointments."),
});

/**
 * Every slot of an invitation with what can be done with it now, for the user
 * to choose from. Opening the invitation marks it read, as in Wilma.
 */
export async function invitationSlotsWith(
  access: Pick<WilmaAccess, "selectStudents" | "client">,
  args: z.infer<typeof invitationSlotsSchema>,
  now: () => Date = () => new Date(),
): Promise<CallToolResult> {
  const [student] = await access.selectStudents(args.student);
  const client = await access.client(student);
  const message = await client.messages.get(args.message_id);
  const invitation = message.invitation;
  if (!invitation) return textResult(`Message ${args.message_id} isn't an event invitation.`, true);
  const at = now();
  const slots = invitation.slots.map((slot) => {
    const state = slotState(slot, at, invitation);
    return {
      ...slotSummary(slot),
      state,
      ...(slot.maxPeople ? { places: `${slot.peopleCount}/${slot.maxPeople}` } : {}),
      ...(state === "not-yet" && slot.enrollStart ? { opens: finnishMinute(slot.enrollStart) } : {}),
      ...(state === "open" && slot.enrollEnd ? { signUpUntil: finnishMinute(slot.enrollEnd) } : {}),
      ...(state === "chosen" && slot.cancelUntil ? { cancelUntil: finnishMinute(slot.cancelUntil) } : {}),
      ...(slot.selectedByOther ? { chosenBy: slot.selectedByOther } : {}),
    };
  });
  return json({
    student: { studentNumber: student.studentNumber, name: student.name },
    subject: message.subject,
    ...(invitation.canDecline ? { canDecline: true } : {}),
    ...(invitation.declined ? { declined: true } : {}),
    open: slots.filter((s) => s.state === "open").length,
    slots,
  });
}

export async function answerInvitationWith(
  access: Pick<WilmaAccess, "selectStudents" | "client">,
  args: AnswerInvitationArgs,
  writes: InvitationWrites = WRITES,
  now: () => Date = () => new Date(),
): Promise<CallToolResult> {
  const [student] = await access.selectStudents(args.student);
  const client = await access.client(student);
  const who = { studentNumber: student.studentNumber, name: student.name };

  try {
    if (args.action === "decline" || args.action === "undo-decline") {
      const undo = args.action === "undo-decline";
      const invitation = (await client.messages.get(args.message_id)).invitation;
      if (!invitation) return textResult(`Message ${args.message_id} isn't an event invitation. ${NOTHING_SENT}`, true);
      if (invitation.declined === !undo) {
        return json({ student: who, action: args.action, alreadyDone: true, declined: invitation.declined });
      }
      const { notice, invitation: after } = await writes.decline(client, args.message_id, { undo });
      return json({ student: who, action: args.action, done: true, notice, declined: after.declined });
    }

    if (!args.slot_id || !args.start) {
      return textResult(`${args.action} needs slot_id and start (from wilma_invitation_slots). ${NOTHING_SENT}`, true);
    }
    const invitation = (await client.messages.get(args.message_id)).invitation;
    if (!invitation) return textResult(`Message ${args.message_id} isn't an event invitation. ${NOTHING_SENT}`, true);
    const slot = invitation.slots.find((s) => s.id === args.slot_id);
    if (!slot) {
      return textResult(
        `The invitation has no slot ${args.slot_id}. Its slots: ${JSON.stringify(invitation.slots.map(slotSummary))}. ${NOTHING_SENT}`,
        true,
      );
    }
    const asked = args.start.replace("T", " ");
    const actual = slot.start ? finnishMinute(slot.start) : null;
    if (actual !== asked) {
      return textResult(
        actual
          ? `Slot ${slot.id} starts ${actual}, not ${asked}. ${NOTHING_SENT} Check the time with the user.`
          : `Wilma shows no start time for slot ${slot.id}, so it can't be checked here. ${NOTHING_SENT} The user can answer in Wilma.`,
        true,
      );
    }

    const state = slotState(slot, now(), invitation);
    // Already as asked: say so instead of sending the form again
    if ((args.action === "apply" && (state === "chosen" || state === "chosen-locked")) || (args.action === "cancel" && state === "open")) {
      return json({ student: who, action: args.action, alreadyDone: true, slot: slotSummary(slot), state });
    }
    const why = blocked(args.action, state, slot);
    if (why) return textResult(`${why} ${NOTHING_SENT}`, true);

    const { notice, invitation: after } = await writes.answer(client, args.message_id, slot.id, args.action, {
      persons: args.action === "apply" ? args.persons : undefined,
    });
    const updated = after.slots.find((s) => s.id === slot.id) ?? slot;
    return json({ student: who, action: args.action, done: true, notice, slot: slotSummary(updated), state: slotState(updated, now(), after) });
  } catch (err) {
    const answer = writeError(err);
    if (answer) return answer;
    throw err;
  }
}
