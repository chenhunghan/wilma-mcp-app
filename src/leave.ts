/**
 * Applying for leave from school that's known in advance, such as a trip:
 * Helsinki's "Lyhytaikainen poissaolo koulutyöstä" ("Exemption from
 * schoolwork"). Reads only: what the form asks.
 *
 * Each city makes its own forms and numbers them, so the form is found by its
 * whole name on "Applications and decisions", and its fields by kind and
 * label. A form built in another way is told, not guessed at.
 */
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { Cheerio } from "cheerio";
import { z } from "zod";
import { readForm, type AnyNode, type WilmaForm } from "../node_modules/@wilm-ai/wilma-client/dist/parsers/forms.js";
import { childOf, decisionsPage, readPage, sameName, wordsOf, type Access, type NewForm, type Page } from "./applications.js";
import { json, textResult } from "./vendor/wilmai/mcp-tools.js";

/** The names of the forms that this server knows, seen in Helsinki. */
const LEAVE_FORMS = ["Lyhytaikainen poissaolo koulutyöstä", "Exemption from schoolwork"];
const FIRST_DAY = ["First day of absence", "Poissaolo alkaa"];
const LAST_DAY = ["Last day of absence", "Poissaolo päättyy"];
const GUARDIANS_NAME = /\bname of the guardian\b|\bhuoltajan nimi\b/i;
const INSTRUCTIONS = ["Instructions", "Ohjeet"];

export const leaveFormSchema = z.object({ student: z.string().min(1).describe("The child: name or student number.") });

interface Asked {
  name: string;
  label: string;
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
export function chooseLeaveForm(forms: NewForm[]): NewForm | string {
  const leave = forms.filter((f) => LEAVE_FORMS.some((name) => sameName(f.name, name)));
  const names = (list: NewForm[]) => list.map((f) => `"${f.name}"`).join(", ");
  if (leave.length === 1) return leave[0];
  if (leave.length) return `Wilma offers ${leave.length} leave forms for this child (${names(leave)}), perhaps one for each school, and this server can't tell which is right. The user can apply in Wilma: Applications and decisions (Hakemukset ja päätökset).`;
  if (!forms.length) return "No links to new applications were found, which doesn't mean that Wilma offers none. The user can look in Wilma: Applications and decisions (Hakemukset ja päätökset).";
  return `This server doesn't know which of Wilma's forms is for leave: ${names(forms)}. The user can apply in Wilma: Applications and decisions (Hakemukset ja päätökset).`;
}

/** Reads the form behind the link; null when the page doesn't have this child's form. */
export function readLeaveForm({ $, url }: Page, link: NewForm, childName: string): LeaveForm | null {
  const noSlash = (path: string | undefined) => path?.replace(/\/$/, "");
  const path = noSlash(link.path.split("?")[0]);
  const found = $("form[action]").filter((_, f) => noSlash(URL.parse($(f).attr("action")!, url)?.pathname) === path);
  if (found.length !== 1) return null;
  const form = readForm($, found, url);
  const value = (name: string) => form.fields.filter(([n]) => n === name).map(([, v]) => v);

  const controls = found.find("input[name], select[name], textarea[name]").toArray().map((el) => ({ el: $(el), name: $(el).attr("name")! })).filter((c) => c.name);
  const typeOf = (el: Cheerio<AnyNode>) => (el.attr("type") ?? "text").toLowerCase();
  const asks = controls.filter(({ el }) => !(el.is("input") && /^(hidden|submit|image|button|reset)$/.test(typeOf(el)))).map(({ el, name }): Asked => {
    const plain = el.is("textarea") ? "text" : el.is("select") ? "select" : typeOf(el) === "text" ? (el.attr("data-type") ?? "line") : typeOf(el);
    const label = $("label").filter((_, l) => $(l).attr("for") !== undefined && $(l).attr("for") === el.attr("id")).first();
    const maxLength = Number.parseInt(el.attr("maxlength") ?? "", 10);
    return {
      name,
      label: wordsOf((label.length ? label : el.closest("label")).clone().find("input, select, textarea, button").remove().end()),
      kind: plain,
      required: el.is("[required]") || el.closest(".required").length > 0,
      ...(maxLength > 0 && plain !== "date" ? { maxLength } : {}),
    };
  });

  const differs: string[] = [];
  const kinds = asks.map((a) => a.kind).join(", ");
  if (kinds !== "date, date, text, line") differs.push(`it asks for ${kinds || "nothing"} instead of date, date, text, line`);
  else {
    if (!FIRST_DAY.some((l) => sameName(l, asks[0].label)) || !LAST_DAY.some((l) => sameName(l, asks[1].label))) differs.push("it isn't sure which date is the first day and which is the last day");
    if (!GUARDIANS_NAME.test(asks[3].label)) differs.push("it isn't sure that the last field is for the guardian's name");
    if (asks.some((a) => !a.required)) differs.push("not all of its fields are marked as required");
  }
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
  const link = chooseLeaveForm(found.forms);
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
