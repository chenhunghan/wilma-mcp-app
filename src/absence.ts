/**
 * Reporting a child's absence ("Ilmoita poissaolosta"), shown to the child's
 * teachers in Wilma. Wilma's form reports one day, and Wilma decides which:
 * today until 12:00, the next day after that.
 *
 * The report tool reads the form again and posts it only when the call names
 * the day and a reason the form offers, so what the user agreed to is what's
 * sent, even when 12:00 passed in between.
 */
import { NotOfferedError, prepareAbsenceReport, sendAbsenceReport } from "@wilm-ai/wilma-client/write";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { WilmaAccess } from "./vendor/wilmai/agent-data.js";
import { json, textResult } from "./vendor/wilmai/mcp-tools.js";
import { NOTHING_SENT, sendOnce, writeError } from "./writes.js";

export interface AbsenceWrites {
  prepare: typeof prepareAbsenceReport;
  send: typeof sendAbsenceReport;
}
const WRITES: AbsenceWrites = { prepare: prepareAbsenceReport, send: sendAbsenceReport };

type Access = Pick<WilmaAccess, "selectStudents" | "client">;

const studentArg = z.string().min(1).describe("The child: name or student number.");

export const absenceFormSchema = z.object({ student: studentArg });

export const reportAbsenceSchema = z.object({
  student: studentArg,
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .describe("YYYY-MM-DD: the day wilma_absence_form showed, which the user agreed to. Must match Wilma's form."),
  reason: z.string().min(1).describe("One of the form's reasons, by its value or label."),
  text: z.string().max(1000).optional().describe("Details for the teachers, in the words the user agreed to. Only when the form accepts text."),
});

async function childClient(access: Access, student: string) {
  const [child] = await access.selectStudents(student);
  return { who: { studentNumber: child.studentNumber, name: child.name }, client: await access.client(child) };
}

/** The day Wilma will report and the reasons the school offers. Changes nothing. */
export async function absenceFormWith(
  access: Access,
  args: z.infer<typeof absenceFormSchema>,
  writes: Pick<AbsenceWrites, "prepare"> = WRITES,
): Promise<CallToolResult> {
  const { who, client } = await childClient(access, args.student);
  try {
    const form = await writes.prepare(client);
    return json({
      student: who,
      date: form.date,
      dateLabel: form.dateLabel,
      reasons: form.reasons,
      acceptsText: form.acceptsText,
      ...(form.guidance ? { guidance: form.guidance } : {}),
    });
  } catch (err) {
    if (err instanceof NotOfferedError) return textResult(err.message, true);
    throw err;
  }
}

export async function reportAbsenceWith(
  access: Access,
  args: z.infer<typeof reportAbsenceSchema>,
  writes: AbsenceWrites = WRITES,
): Promise<CallToolResult> {
  const { who, client } = await childClient(access, args.student);
  try {
    const form = await writes.prepare(client);
    if (!form.date) {
      return textResult(
        `Wilma's form doesn't say which day it reports${form.dateLabel ? ` ("${form.dateLabel}")` : ""}, so the day can't be checked here. ${NOTHING_SENT} The user can report in Wilma.`,
        true,
      );
    }
    if (form.date !== args.date) {
      return textResult(
        `Wilma's form now reports ${form.date} (${form.dateLabel}), not ${args.date}: Wilma reports today until 12:00 and the next day after that. ${NOTHING_SENT} Check the day with the user.`,
        true,
      );
    }
    const wanted = args.reason.trim().toLowerCase();
    const reason = form.reasons.find((r) => r.value === args.reason || r.label.toLowerCase() === wanted);
    if (!reason) {
      return textResult(`The school's reasons are: ${form.reasons.map((r) => r.label).join(", ")}. ${NOTHING_SENT}`, true);
    }
    const details = args.text?.trim() ?? "";
    if (details && !form.acceptsText) {
      return textResult(
        `This school's absence form has no field for details. ${NOTHING_SENT} Ask the user whether to report without them.`,
        true,
      );
    }
    const { notice } = await sendOnce(() => writes.send(client, form, { reason: reason.value, ...(details ? { text: details } : {}) }));
    return json({ student: who, done: true, date: form.date, dateLabel: form.dateLabel, reason: reason.label, notice });
  } catch (err) {
    const answer = writeError(
      err,
      "the report",
      "Ask the user to check the child's lesson notes in Wilma, or look with wilma_lesson_notes for that day, before reporting again.",
    );
    if (answer) return answer;
    throw err;
  }
}
