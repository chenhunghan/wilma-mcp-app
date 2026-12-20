/**
 * What every tool that changes Wilma shares: the annotations that make apps
 * ask before each call, the hourly limits, and answers that say whether
 * anything reached Wilma. The writes themselves are
 * @wilm-ai/wilma-client/write's: prepare reads Wilma's form, send posts it
 * once and never retries.
 */
import { SessionEndedError } from "@wilm-ai/wilma-client/core";
import { NotOfferedError, WriteRefusedError, WriteUnconfirmedError } from "@wilm-ai/wilma-client/write";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { textResult } from "./vendor/wilmai/mcp-tools.js";

export const NOTHING_SENT = "Nothing was sent to Wilma.";

/** A write tool: changes Wilma, outside this server, and twice is not once. */
export const WRITE_ANNOTATIONS = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true } as const;

export interface WriteBudget {
  bucket: string;
  limit: number;
  /** Plural, as in "20 invitation answers were sent in the last hour". */
  label: string;
}

// One bucket per kind: an assistant looping on one kind of write can't use up another's.
export const INVITATION_ANSWERS: WriteBudget = { bucket: "invitation-answers", limit: 20, label: "invitation answers" };
// A family reports a sick child once a day; 10 leaves room for several children and a corrected retry.
export const ABSENCE_REPORTS: WriteBudget = { bucket: "absence-reports", limit: 10, label: "absence reports" };

const HOUR = 3_600_000;

/** Counts one write; an answer refusing it once the hour's limit is reached, else null. */
export async function overWriteLimit(
  vault: { rateLimit(bucket: string, limit: number, windowMs: number): Promise<{ ok: boolean }> },
  budget: WriteBudget,
): Promise<CallToolResult | null> {
  const { ok } = await vault.rateLimit(budget.bucket, budget.limit, HOUR);
  if (ok) return null;
  return textResult(`${budget.limit} ${budget.label} were sent in the last hour, this server's limit. Nothing was sent; try again later.`, true);
}

/**
 * Turns the library's write errors into answers that say whether anything
 * reached Wilma; null for any other error. `what` names the write ("the
 * answer"), `check` says where the user sees whether an unconfirmed one went
 * through.
 */
export function writeError(err: unknown, what: string, check: string): CallToolResult | null {
  if (err instanceof NotOfferedError) return textResult(`${err.message} ${NOTHING_SENT}`, true);
  if (err instanceof WriteRefusedError) return textResult(`Wilma refused it: ${err.message} Nothing changed.`, true);
  if (err instanceof WriteUnconfirmedError) {
    return textResult(`${err.message} It may have gone through: don't send it again. ${check}`, true);
  }
  if (err instanceof SessionEndedError) {
    return textResult(
      `Wilma ended the session before ${what} could be sent. ${NOTHING_SENT} Calling this again logs in again and sends it once, if the user still wants it.`,
      true,
    );
  }
  return null;
}
