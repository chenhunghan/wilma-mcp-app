/**
 * Applying for leave from school that's known in advance, such as a trip:
 * Helsinki's "Lyhytaikainen poissaolo koulutyöstä" ("Exemption from
 * schoolwork").
 *
 * Each city makes its own forms and numbers them. Where the numbers are known
 * (KNOWN_WILMAS), the form and its fields are found by them, in any language.
 * Elsewhere the form is found by its whole name on "Applications and
 * decisions", and its fields by kind and label. A form built in another way is
 * told, not guessed at, and never sent.
 *
 * The apply tool reads the form again and posts it once, as Wilma's page
 * would. Wilma shows a saved form again, so a form that comes back says
 * nothing by itself: "done" needs the saved application, or one more on the
 * list. The vault holds a second application back (Vault.claimLeave).
 */
import { finnishDateString, SessionEndedError, type WilmaSession } from "@wilm-ai/wilma-client/core";
import { WriteRefusedError, WriteUnconfirmedError } from "@wilm-ai/wilma-client/write";
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { Cheerio } from "cheerio";
import { z } from "zod";
import { pageErrors, readForm, setField, type AnyNode, type WilmaForm } from "../node_modules/@wilm-ai/wilma-client/dist/parsers/forms.js";
import { childOf, decisionsPage, isoDates, pageOf, readPage, sameName, undecided, wordsOf, type Access, type NewForm, type Page } from "./applications.js";
import type { Vault } from "./vault.js";
import { json, textResult } from "./vendor/wilmai/mcp-tools.js";
import { MaybeSentError, NOTHING_SENT, sendOnce, writeError } from "./writes.js";

/**
 * Where the leave form is known by its numbers, on that city's own Wilma only:
 * on another one, the same numbers are other forms. In Helsinki the form is 314
 * in Finnish and 618 in English, for the same child and with the same fields
 * (26 December 2026).
 */
const KNOWN_WILMAS = new Map<string, { forms: string[]; fields: Map<string, string> }>([
  ["https://helsinki.inschool.fi", { forms: ["314", "618"], fields: new Map([["pfield70", "first day"], ["pfield71", "last day"], ["pfield72", "reason"], ["pfield7", "guardian's name"]]) }],
]);

const hasKnownNumber = (form: NewForm, origin: string) => KNOWN_WILMAS.get(origin)?.forms.includes(form.id) ?? false;

/** The names of the forms that this server knows, seen in Helsinki. */
const LEAVE_FORMS = ["Lyhytaikainen poissaolo koulutyöstä", "Exemption from schoolwork"];

/** What the form asks, in its order: the kind of field, and its label as a whole. The reason's also by its word alone. */
const QUESTIONS: { is: string; kind: string; labelled: (label: string) => boolean }[] = [
  { is: "first day", kind: "date", labelled: oneOf("First day of absence", "Poissaolo alkaa") },
  { is: "last day", kind: "date", labelled: oneOf("Last day of absence", "Poissaolo päättyy") },
  { is: "reason", kind: "text", labelled: (label) => /\breason\b|syy\b/i.test(label) },
  { is: "guardian's name", kind: "line", labelled: oneOf("Name of the guardian applying", "Lomakkeen täyttäjä") },
];
const KINDS = QUESTIONS.map((q) => q.kind).join(", ");

/** Whether a label is one of these, also with a colon or a star after it */
function oneOf(...known: string[]) {
  return (label: string) => known.some((k) => sameName(k, label.replace(/[\s:*]+$/, "")));
}

const INSTRUCTIONS = ["Instructions", "Ohjeet"];

export const leaveFormSchema = z.object({ student: z.string().min(1).describe("The child: name or student number.") });

const MAX_DAYS = 31;
const dayArg = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

// Strict: an argument that the form has no field for would otherwise be left out without a word
export const applyLeaveSchema = z.strictObject({
  student: z.string().min(1).describe("The child: name or student number."),
  form: z.string().min(1).describe("The form's name, as wilma_leave_form gave it."),
  from: dayArg.describe("YYYY-MM-DD: the first day of absence."),
  to: dayArg.describe("YYYY-MM-DD: the last day of absence; for one day, the same day."),
  reason: z.string().min(1).max(2000).describe("In the words the user agreed to."),
  guardian: z.string().min(1).describe("The name of the guardian applying, as wilma_leave_form gave it."),
  looked_after: z
    .string()
    .optional()
    .describe("Only when an answer asked for it: the time it gave, once the user has looked in Wilma since and wants this application sent too."),
});

interface Asked {
  name: string;
  label: string;
  /** What it's for, in English; only when this server knows it by its number or its label */
  is?: string;
  /** date, text (several lines), line, or the form's own word for another kind */
  kind: string;
  required: boolean;
  maxLength?: number;
}

export interface LeaveForm {
  form: WilmaForm;
  asks: Asked[];
  instructions: string;
  /** The guardian's name, as Wilma filled it in */
  guardian: string;
  /** How it differs from the form that this server knows; empty when it doesn't */
  differs: string[];
}

/** The leave form's link, or why there isn't one to use. */
export function chooseLeaveForm({ page, forms }: { page: Page; forms: NewForm[] }, origin: string): NewForm | string {
  if (!page.whole) return "Wilma's list of forms ended before its end, so another leave form may be missing from it. It can be asked for again.";
  const leave = forms.filter((f) => hasKnownNumber(f, origin) || LEAVE_FORMS.some((name) => sameName(f.name, name)));
  const names = (list: NewForm[]) => list.map((f) => `"${f.name}"`).join(", ");
  if (leave.length === 1) return leave[0];
  if (leave.length) return `Wilma offers ${leave.length} leave forms for this child (${names(leave)}), perhaps one for each school, and this server can't tell which is right. The user can apply in Wilma: Applications and decisions (Hakemukset ja päätökset).`;
  if (!forms.length) return "No links to new applications were found, which doesn't mean that Wilma offers none. The user can look in Wilma: Applications and decisions (Hakemukset ja päätökset).";
  return `This server doesn't know which of Wilma's forms is for leave: ${names(forms)}. One that's missing may be offered in Wilma in Finnish. The user can apply in Wilma: Applications and decisions (Hakemukset ja päätökset).`;
}

/** Whether a call names this form: as Wilma does now, or a known one as it's called in the other language. */
const isCalled = (called: string, link: NewForm, origin: string) =>
  sameName(called, link.name) || (hasKnownNumber(link, origin) && LEAVE_FORMS.some((name) => sameName(called, name)));

/** Reads the form behind the link; null when the page doesn't have this child's form. */
export function readLeaveForm({ $, url, whole }: Page, link: NewForm, childName: string): LeaveForm | null {
  const noSlash = (path: string | undefined) => path?.replace(/\/$/, "");
  const path = noSlash(link.path.split("?")[0]);
  const found = $("form[action]").filter((_, f) => noSlash(URL.parse($(f).attr("action")!, url)?.pathname) === path);
  if (found.length !== 1) return null;
  const form = readForm($, found, url);
  const numbered = KNOWN_WILMAS.get(new URL(url).origin)?.fields;
  const value = (name: string) => form.fields.filter(([n]) => n === name).map(([, v]) => v);

  const controls = found.find("input[name], select[name], textarea[name]").toArray().map((el) => ({ el: $(el), name: $(el).attr("name")! })).filter((c) => c.name);
  const typeOf = (el: Cheerio<AnyNode>) => (el.attr("type") ?? "text").toLowerCase();
  const asks = controls.filter(({ el }) => !(el.is("input") && /^(hidden|submit|image|button|reset)$/.test(typeOf(el)))).map(({ el, name }): Asked => {
    const plain = el.is("textarea") ? "text" : el.is("select") ? "select" : typeOf(el) === "text" ? (el.attr("data-type") ?? "line") : typeOf(el);
    const label = $("label").filter((_, l) => $(l).attr("for") !== undefined && $(l).attr("for") === el.attr("id")).first();
    const maxLength = Number.parseInt(el.attr("maxlength") ?? "", 10);
    const words = wordsOf((label.length ? label : el.closest("label")).clone().find("input, select, textarea, button").remove().end());
    const labelled = QUESTIONS.find((q) => q.labelled(words));
    const known = numbered ? QUESTIONS.find((q) => q.is === numbered.get(name)) : labelled;
    const sure = known?.kind === plain && (!labelled || labelled === known);
    return {
      name,
      label: words,
      ...(sure && { is: known.is }),
      kind: plain,
      required: el.is("[required]") || el.closest(".required").length > 0,
      ...(maxLength > 0 && plain !== "date" ? { maxLength } : {}),
    };
  });

  const differs: string[] = [];
  const kinds = asks.map((a) => a.kind).join(", ");
  if (kinds !== KINDS) differs.push(`it asks for ${kinds || "nothing"} instead of ${KINDS}`);
  else {
    const unsure = QUESTIONS.filter((q, i) => asks[i].is !== q.is).map((q) => q.is);
    if (unsure.length) differs.push(`it isn't sure which field is for the ${unsure.join(" and the ")}`);
    if (asks.some((a) => value(a.name).length !== 1)) differs.push("two of its fields have the same name");
    if (asks.some((a) => !a.required)) differs.push("not all of its fields are marked as required");
  }
  if (!whole) differs.push("its page ended before its end");
  const own = ["formkey", "checkcode", "formid", "editid", "sid"];
  const hidden = controls.filter(({ el, name }) => el.is("input") && typeOf(el) === "hidden" && !own.includes(name)).length;
  if (hidden) differs.push(`it has ${hidden} hidden ${hidden === 1 ? "field" : "fields"} more`);
  if (value("editid").join() !== "0") differs.push("it isn't a new application");
  if (value("formid").join() !== link.id) differs.push("its number is another form's");
  if (["formkey", "checkcode", "sid"].some((n) => value(n).length !== 1 || !value(n)[0]) || (link.sid && link.sid !== value("sid")[0])) differs.push("its keys aren't as expected");
  if (!form.buttons.some((b) => b.name === "savebtn")) differs.push("it has no save button");

  // Only the panel that calls itself instructions, and only without labels: the next one has the child's birthday, address and teacher
  const first = found.find(".panel").first();
  const isInstructions = INSTRUCTIONS.some((name) => sameName(wordsOf(first.find("h1, h2, h3, h4").first()), name));
  const told = !isInstructions || first.find("label, input, textarea, select, [id^=f-]").length ? "" : wordsOf(first.find("p"));
  const names = childName.toLowerCase().split(/[\s-]+/).filter(Boolean);
  const namesChild = (told.toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? []).some((word) => names.some((n) => word === n || word === `${n}n`));
  const instructions = namesChild ? "" : told;
  return { form, asks, instructions, guardian: differs.length ? "" : value(asks[3].name).join().trim(), differs };
}

export async function leaveFormWith(access: Access, { student }: z.infer<typeof leaveFormSchema>): Promise<CallToolResult> {
  const { who, session } = await childOf(access, student);
  const found = await decisionsPage(session);
  if (typeof found === "string") return textResult(found, true);
  const link = chooseLeaveForm(found, session.origin);
  if (typeof link === "string") return textResult(link, true);
  const read = readLeaveForm(await readPage(session, link.path), link, who.name);
  if (!read) return textResult(`Wilma didn't show the leave form "${link.name}" where its link leads. The user can look in Wilma: Applications and decisions (Hakemukset ja päätökset).`, true);
  return json({
    student: who,
    form: link.name,
    ...(read.instructions ? { instructions: read.instructions } : {}),
    asks: read.asks.map(({ name: _, ...asked }) => asked),
    ...(read.guardian ? { guardian: read.guardian } : {}),
    ...(read.differs.length ? { notes: [`The form isn't built as this server knows it: ${read.differs.join("; ")}.`] } : {}),
  });
}

const IN_WILMA = "Applications and decisions (Hakemukset ja päätökset)";

/** Why these can't be sent, before Wilma is asked for anything; null when they can. */
function wrongArguments({ from, to, reason }: z.infer<typeof applyLeaveSchema>, today: string): string | null {
  const days = [from, to].map((day) => new Date(`${day}T12:00:00Z`));
  for (const [i, day] of [from, to].entries()) {
    if (Number.isNaN(days[i].getTime()) || !days[i].toISOString().startsWith(day)) return `There's no day ${day}.`;
  }
  if (to < from) return `The last day (${to}) is before the first (${from}).`;
  if (from < today) return `The first day (${from}) has passed: today is ${today}.`;
  if (days[1].getTime() - days[0].getTime() >= MAX_DAYS * 86_400_000) return `This server applies for at most ${MAX_DAYS} days at once. The user can apply for more in Wilma: ${IN_WILMA}.`;
  if (!reason.trim()) return "The application needs a reason.";
  if (/(?![\n\r\t])[\p{Cc}\p{Cs}]/u.test(reason)) return "The reason has characters that a form can't take.";
  return null;
}

/** Whether Wilma's answer shows this application saved: this form's, with a number of its own and what was sent. */
function showsSaved({ $, url, whole }: Page, link: NewForm, session: WilmaSession, sent: [string, string][]): boolean {
  if (!whole) return false;
  const found = $("form").filter((_, f) => $(f).find('input[name="formid"]').attr("value") === link.id);
  if (found.length !== 1 || !URL.parse(found.attr("action") ?? "", url)?.pathname.startsWith(session.getPrefixedPath("/forms/"))) return false;
  const { fields } = readForm($, found, url);
  // Two values under one name aren't what was sent, also when they look like it together
  const shows = (name: string, right: (value: string) => boolean) => {
    const values = fields.filter(([n]) => n === name).map(([, v]) => v);
    return values.length === 1 && right(values[0]);
  };
  return shows("formid", (id) => id === link.id) && shows("editid", (id) => /^[1-9]\d*$/.test(id)) && sent.every(([name, v]) => shows(name, (shown) => sameName(isoDates(shown), isoDates(v))));
}

/** Whose leave a call is about, the version of the Wilma login it began with, and whether its form may have left. */
export interface About {
  child: string;
  login: number;
  sending?: boolean;
}

/**
 * Siblings are often away on the same days, so an answer that isn't "done"
 * begins with the child, whatever went wrong and wherever, and says so when
 * nothing was sent: one that's done and one that's unclear can't be mixed up.
 */
export async function forChild(student: string, vault: Pick<Vault, "loginVersion">, run: (about: About) => Promise<CallToolResult>): Promise<CallToolResult> {
  const about: About = { child: student, login: await vault.loginVersion() };
  const result = await run(about);
  if (!result.isError) return result;
  const [{ text }] = result.content as { type: "text"; text: string }[];
  const said = about.sending || /nothing was sent|wasn't sent/i.test(text);
  return textResult(`Leave for ${about.child}: ${text}${said ? "" : ` ${NOTHING_SENT}`}`, true);
}

/** Called through forChild, which completes its refusals. */
export async function applyLeaveWith(
  access: Access,
  vault: Pick<Vault, "claimLeave" | "settleLeave">,
  args: z.infer<typeof applyLeaveSchema>,
  about: About,
  now: () => Date = () => new Date(),
): Promise<CallToolResult> {
  const no = (why: string) => textResult(why, true);
  const wrong = wrongArguments(args, finnishDateString(now()));
  if (wrong) return no(wrong);
  const reason = args.reason.trim().replace(/\r\n?|\n/g, "\r\n"); // as browsers send lines

  const { who, session } = await childOf(access, args.student);
  about.child = who.name || args.student;
  const list = await decisionsPage(session);
  if (typeof list === "string") return no(list);
  const link = chooseLeaveForm(list, session.origin);
  if (typeof link === "string") return no(link);
  if (!isCalled(args.form, link, session.origin)) return no(`Wilma's leave form for this child is "${link.name}", not "${args.form}". Show the user which form it is.`);
  const page = await readPage(session, link.path);
  const mark = session.sessionMark;
  const read = readLeaveForm(page, link, who.name);
  if (!read) return no(`Wilma didn't show the leave form "${link.name}" where its link leads.`);
  if (read.differs.length) return no(`The form isn't built as this server knows it: ${read.differs.join("; ")}. The user can apply in Wilma: ${IN_WILMA}.`);
  if (!read.guardian) return no(`Wilma hasn't filled in the guardian's name on the form. The user can apply in Wilma: ${IN_WILMA}.`);
  if (!sameName(read.guardian, args.guardian)) return no(`On Wilma's form the guardian applying is ${read.guardian}, not ${args.guardian}. Show the user whose name it has.`);
  const [first, last, why, guardian] = read.asks;
  if (why.maxLength && reason.length > why.maxLength) return no(`The form takes a reason of at most ${why.maxLength} characters.`);

  const written: [string, string][] = [
    [first.name, finnishDay(args.from)],
    [last.name, finnishDay(args.to)],
    [why.name, reason],
  ];
  const button = read.form.buttons.find((b) => b.name === "savebtn")!;
  const fields = [...written.reduce((all, [name, value]) => setField(all, name, value), read.form.fields), [button.name, button.value] as [string, string]];
  const errorsBefore = pageErrors(page.$);
  const undecidedBefore = undecided(list.page, link.name);

  // Not the form's number: it may change with the language, and would let a second one through
  const key = `${session.origin}/${who.studentNumber}`;
  const claim = await vault.claimLeave(key, about.login, args.looked_after?.trim() || undefined);
  if (!claim.ok) return no(claim.loginChanged ? "The Wilma login on this server changed before this could be sent. Ask the user whether they still want it." : heldBack(claim.last));
  about.sending = true;

  try {
    const seen = await sendOnce(async () => {
      if (session.sessionMark !== mark) throw new SessionEndedError("The Wilma session changed after the form was read; nothing was sent.");
      const resp = await session.submit(read.form.action, fields);
      // The library has checked that the session is alive before it returns a 403
      if (resp.status === 403 || resp.status === 429) throw new WriteRefusedError(`Wilma answered HTTP ${resp.status}; nothing was changed.`);
      const answer = await pageOf(resp);
      if (resp.ok) {
        const says = pageErrors(answer.$);
        const error = says !== errorsBefore ? says : null;
        if (!error && showsSaved(answer, link, session, [...written, [guardian.name, read.guardian]])) return "Wilma saved it, and showed it with these days and this reason.";
        if (error && readLeaveForm(answer, link, who.name)?.differs.length === 0) throw new WriteRefusedError(`Wilma didn't take the application: ${error}`);
      }
      const after = await decisionsPage(session);
      const undecidedAfter = typeof after === "string" ? null : undecided(after.page, link.name);
      if (undecidedBefore !== null && undecidedAfter !== null && undecidedAfter > undecidedBefore) {
        return `Wilma's list now has one more application on this form that waits for a decision. The list doesn't show the days, so ask the user to check them in Wilma: ${IN_WILMA}.`;
      }
      throw new WriteUnconfirmedError("Wilma didn't show whether it took the application.");
    });
    // Its outcome is known, whatever happens to the note about it: without the note, the next one is held back
    await vault.settleLeave(key, claim.id, true).catch(() => undefined);
    return json({ student: who, done: true, form: link.name, from: args.from, to: args.to, reason: args.reason.trim(), guardian: read.guardian, seen });
  } catch (err) {
    if (!(err instanceof MaybeSentError || err instanceof WriteUnconfirmedError)) await vault.settleLeave(key, claim.id, false).catch(() => undefined);
    const answer = writeError(
      err,
      "the application",
      `Ask the user to look in Wilma: ${IN_WILMA}. wilma_applications shows the same list. If it isn't on the list yet, it may still have arrived.`,
    );
    if (answer) return answer;
    throw err;
  }
}

/** "2027-01-07" → "07.01.2027", as the date picker on Wilma's page writes it. */
const finnishDay = (iso: string) => iso.split("-").reverse().join(".");

function heldBack(last: { at: string; sent: boolean } | null): string {
  if (!last) return "This server knows of no earlier application for leave for this child, so leave looked_after out.";
  return [
    last.sent
      ? `This server sent an application for this child's leave at ${last.at}.`
      : `This server started to send an application for this child's leave at ${last.at}, and it isn't known whether Wilma took it.`,
    `This one wasn't sent. First ask the user to look in Wilma: ${IN_WILMA}. If they have looked and want this one sent too, such as for a second trip, call this again with looked_after "${last.at}".`,
  ].join(" ");
}
