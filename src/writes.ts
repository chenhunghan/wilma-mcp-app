/**
 * What every tool that changes Wilma shares: the annotations that make apps
 * ask before each call, the hourly limits, and answers that say whether
 * anything reached Wilma. The writes themselves are
 * @wilm-ai/wilma-client/write's: prepare reads Wilma's form, send posts it
 * once and never retries.
 */
import { AuthenticationError, SessionEndedError } from "@wilm-ai/wilma-client/core";
import { NotOfferedError, WriteRefusedError, WriteUnconfirmedError } from "@wilm-ai/wilma-client/write";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { GivenUpError, duringSend, type FormSent } from "./call.js";
import { loginUnclear } from "./transport.js";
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
// Leave is rare; as for absences.
export const LEAVE_APPLICATIONS: WriteBudget = { bucket: "leave-applications", limit: 10, label: "applications for leave" };
// Answers and new messages both reach a teacher's inbox: one budget for the two.
export const MESSAGES: WriteBudget = { bucket: "messages", limit: 20, label: "messages and answers" };

const HOUR = 3_600_000;

/**
 * Whether Wilma refused the login. The library throws the same class, without
 * asking Wilma, when someone logged out of Wilma while the call was running.
 */
export const loginRefused = (err: unknown): err is AuthenticationError => err instanceof AuthenticationError && !/not logged in/i.test(err.message);

/** Counts one write; an answer refusing it once the hour's limit is reached, else null. */
export async function overWriteLimit(
  vault: { rateLimit(bucket: string, limit: number, windowMs: number): Promise<{ ok: boolean }> },
  budget: WriteBudget,
): Promise<CallToolResult | null> {
  const { ok } = await vault.rateLimit(budget.bucket, budget.limit, HOUR);
  if (ok) return null;
  return textResult(`${budget.limit} ${budget.label} were tried in the last hour, this server's limit. Nothing was sent; try again later.`, true);
}

/**
 * Something failed inside a send without saying that nothing was sent, such
 * as the read that confirms it after the form was posted: it may have
 * reached Wilma.
 */
export class MaybeSentError extends Error {
  /** The answer for the assistant, when the error goes on to withAccess (a login that it must record as refused, or pause). */
  answer?: CallToolResult;
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "MaybeSentError";
  }
}

/**
 * Runs one send. Errors that say nothing reached Wilma pass through; any
 * other becomes MaybeSentError, so the answer never invites a second send.
 */
export async function sendOnce<T>(send: () => Promise<T>): Promise<T> {
  const form: FormSent = {};
  try {
    return await duringSend(form, send);
  } catch (err) {
    // A status on the page that a form led to says nothing about the form; Wilma's own words there do.
    const status = form.redirected && err instanceof WriteRefusedError && /^Wilma answered HTTP \d+/.exec(err.message);
    if (status) throw new MaybeSentError(`${status[0]} after it got this`);
    if (err instanceof NotOfferedError || err instanceof WriteRefusedError || err instanceof WriteUnconfirmedError || err instanceof GivenUpError) throw err;
    // The library says "nothing was sent" also when the session ended after Wilma took the form, on the page that follows.
    if (err instanceof SessionEndedError && /nothing was sent/i.test(err.message)) {
      throw form.taken ? new MaybeSentError("Wilma ended the session right after it got this") : err;
    }
    throw new MaybeSentError(err);
  }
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
  if (err instanceof MaybeSentError) {
    // What failed can come with advice of its own ("try again in a few minutes"), which would invite a second send
    const why = err.message.replace(/[.;]\s+(try again|don't retry)\b[^.]*/gi, "").replace(/\.$/, "");
    const answer = textResult(`Something failed while sending ${what} (${why}). It may have gone through: don't send it again. ${check}`, true);
    if (!loginRefused(err.cause) && !loginUnclear(err.cause)) return answer;
    // The login failed while confirming: withAccess records that (so it isn't tried again and again) and answers this.
    err.answer = answer;
    return null;
  }
  if (err instanceof SessionEndedError) {
    return textResult(
      `Wilma ended the session before ${what} could be sent. ${NOTHING_SENT} Calling this again logs in again and sends it once, if the user still wants it.`,
      true,
    );
  }
  return null;
}
