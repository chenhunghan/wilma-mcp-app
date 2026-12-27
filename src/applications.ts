/**
 * "Applications and decisions" (Hakemukset ja päätökset): what a child's
 * family has applied for, what the school decided, and which forms Wilma
 * offers. Reads only.
 *
 * @wilm-ai/wilma-client has nothing for these pages, so this reads them with
 * its session and its form reader. The list is known from Helsinki's pages in
 * English and Finnish (December 2026).
 * A page in any other form isn't guessed at: the answer says that it wasn't
 * understood and how it's built, without its words, so that this can be taught
 * to read it.
 */
import { APIError, type WilmaClient, type WilmaSession } from "@wilm-ai/wilma-client/core";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { load, type Cheerio, type CheerioAPI } from "cheerio";
import { z } from "zod";
// Not exported by the package; the Worker bundles the file that /write uses. Upstream candidate.
import type { AnyNode } from "../node_modules/@wilm-ai/wilma-client/dist/parsers/forms.js";
import type { WilmaAccess } from "./vendor/wilmai/agent-data.js";
import { json, textResult } from "./vendor/wilmai/mcp-tools.js";

export type Access = Pick<WilmaAccess, "students" | "selectStudents" | "client">;

export const applicationsSchema = z.object({ student: z.string().min(1).describe("The child: name or student number.") });

/** One page of a child's Wilma. */
export interface Page {
  $: CheerioAPI;
  url: string;
  /** False when the page ended before its end */
  whole: boolean;
}

export async function childOf(access: Access, student: string) {
  const [child] = await access.selectStudents(student);
  const client: WilmaClient = await access.client(child);
  // Private in the library's types only. Its own session, so a login is shared and a session that ended is renewed.
  const session: WilmaSession = client["session"];
  return { who: { studentNumber: child.studentNumber, name: child.name }, session };
}

export const readPage = async (session: WilmaSession, path: string): Promise<Page> => pageOf(await session.get(path));

export async function pageOf(resp: Awaited<ReturnType<WilmaSession["get"]>>): Promise<Page> {
  const html = await resp.text();
  return { $: load(html), url: resp.url, whole: /<\/html>/i.test(html) };
}

const clean = (text: string) => text.replace(/\u00ad/g, "").replace(/\s+/g, " ").trim();

/** An element's words, with a space between its parts: `<div>Approved</div><div>4.9.</div>` isn't "Approved4.9.". */
export function wordsOf(nodes: Cheerio<AnyNode>): string {
  const out: string[] = [];
  const walk = (node: AnyNode): void => {
    if (node.type === "text") out.push(node.data);
    else if ("children" in node) node.children.forEach(walk);
  };
  nodes.toArray().forEach(walk);
  return clean(out.join(" "));
}

export const sameName = (a: string, b: string) => clean(a).normalize("NFC").toLowerCase() === clean(b).normalize("NFC").toLowerCase();

// ---------------------------------------------------------------------------
// The page

/** A form that can be filled in, from its link on the list page. */
export interface NewForm {
  name: string;
  /** Path and query on this Wilma */
  path: string;
  id: string;
  /** The school's number, when the link has one */
  sid: string | null;
}

/** The links to this child's new forms, whatever stands around them. */
function newForms({ $, url }: Page, session: WilmaSession): NewForm[] {
  const start = session.getPrefixedPath("/forms/");
  const found = new Map<string, NewForm>();
  for (const a of $("a[href]").toArray()) {
    const target = URL.parse($(a).attr("href")!, url);
    if (!target || target.origin !== new URL(url).origin || !target.pathname.startsWith(start)) continue;
    const id = /^(\d+)\/new\/?$/.exec(target.pathname.slice(start.length))?.[1];
    const name = wordsOf($(a)) || clean($(a).attr("title") ?? "");
    const path = target.pathname + target.search;
    if (id && name) found.set(path, { name, path, id, sid: target.searchParams.get("sid") });
  }
  return [...found.values()];
}

/**
 * Wilma's column headings → the answer's names, as Helsinki's pages have them;
 * "Päätöksen päivämäärä" from the guide of a school in Kotka (2024). Any other
 * column keeps Wilma's own heading.
 */
const COLUMNS = new Map([
  ["school", "school"], ["koulu", "school"],
  ["application", "form"], ["hakemus", "form"],
  ["application date", "applied"], ["hakemuksen pvm", "applied"],
  ["decision", "decision"], ["päätös", "decision"],
  ["decision date", "decided"], ["päätöksen pvm", "decided"], ["päätöksen päivämäärä", "decided"],
  ["decision valid", "valid"], ["päätöksen voimassaolo", "valid"],
]);
const DATES = ["applied", "decided", "valid"];
/** A day or two, with a dash between or beside them, and nothing else */
const ONLY_DATES = /^(?:[–-] ?)?\d{1,2}\.\d{1,2}\.\d{4}(?: ?[–-](?: ?\d{1,2}\.\d{1,2}\.\d{4})?)?$/;

/** What Wilma writes instead of a list, from Parkano's guide (2017). Its English words haven't been seen. */
const EMPTY = "Opiskelijalla ei ole hakemuksia tai päätöksiä.";

/** "3.9.2026 – 4.9.2026" → "2026-09-03 – 2026-09-04"; a day that doesn't exist, such as 31.2., stays as Wilma wrote it. */
export const isoDates = (text: string): string =>
  text.replace(/(?<!\d)(\d{1,2})\.(\d{1,2})\.(\d{4})(?!\d)/g, (written, d: string, m: string, y: string) => {
    const iso = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
    const date = new Date(`${iso}T12:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(iso) ? iso : written;
  });

type Row = Record<string, string>;
/** `waiting`: an application with nothing about a decision, as Wilma shows one that waits: only the school, the form and the application's date */
interface Listed {
  row: Row;
  waiting: boolean;
}

/** A table's rows under its headings, or null when it isn't a list of applications. */
function readTable($: CheerioAPI, table: Cheerio<AnyNode>): { rows: Listed[]; unread: number } | null {
  const rows = table.find("tr").filter((_, tr) => $(tr).closest("table").is(table) && !$(tr).closest("tfoot").length).toArray();
  const at = rows.findIndex((tr) => $(tr).children("th").length > 0 && !$(tr).children("td").length);
  if (at === -1 || $(rows[at]).children("[colspan], [rowspan]").length) return null;
  const columns: string[] = [];
  for (const [i, th] of $(rows[at]).children("th").toArray().entries()) {
    const heading = wordsOf($(th));
    const name = COLUMNS.get(heading.toLowerCase()) ?? (heading || `column ${i + 1}`);
    let own = name;
    for (let n = 2; columns.includes(own); n += 1) own = `${name} ${n}`;
    columns.push(own);
  }
  if (!columns.includes("form") || !columns.includes("decision")) return null;
  const read: Listed[] = [];
  let unread = at;
  for (const tr of rows.slice(at + 1)) {
    const elements = $(tr).children("td, th").toArray();
    const cells = elements.map((cell) => wordsOf($(cell)));
    const row: Row = {};
    // An empty cell is left out. A decision that the school made by itself has no application, and one that's waiting no decision.
    cells.forEach((cell, i) => cell && (row[columns[i]] = DATES.includes(columns[i]) || ONLY_DATES.test(cell) ? isoDates(cell) : cell));
    // No picture either: only the link without words that Wilma has there while an application waits.
    // A row without a decision's words is read only with an application.
    const bare = $(elements[columns.indexOf("decision")]).children().toArray().every((el) => $(el).is("a") && !$(el).children().length && Object.keys(el.attribs).join() === "href");
    const waiting = bare && columns.includes("decided") && Object.keys(row).every((name) => ["school", "form", "applied"].includes(name));
    if (cells.length === columns.length && (row.form || row.decision) && !$(tr).children("[colspan], [rowspan]").length) read.push({ row, waiting });
    else unread += 1;
  }
  return { rows: read, unread };
}

const OUTLINE_LENGTH = 1500;

/**
 * How a page is built: elements and classes with counts, its title and column
 * headings. No other words, and in those no numbers and no child's name.
 */
function layout({ $ }: Page, names: string[]) {
  const parts = names.flatMap((n) => n.split(/[\s-]+/)).filter(Boolean);
  const numberless = (text: string) => text.replace(/\d+/g, "#");
  const nameless = (text: string) =>
    numberless(text.replace(/[\p{L}\p{M}]+/gu, (word) => (parts.some((p) => word.toLowerCase().startsWith(p.toLowerCase())) ? "…" : word))).slice(0, 80);
  const draw = (el: AnyNode): string => {
    const classes = ($(el).attr("class") ?? "").split(/\s+/).filter(Boolean).map((c) => `.${numberless(c)}`);
    const kids = $(el).children().toArray().map(draw);
    const runs = kids.filter((k, i) => k !== kids[i - 1]).length;
    const inside: string[] = [];
    for (let i = 0; i < kids.length; ) {
      let n = 1;
      while (kids[i + n] === kids[i]) n += 1;
      inside.push(n > 1 ? `${kids[i]} ×${n}` : kids[i]);
      i += n;
    }
    return `${"name" in el ? el.name : ""}${classes.join("")}${runs ? `{${inside.join(" ")}}` : ""}`;
  };
  const main = $("main").length ? $("main") : $("body");
  const outline = main.toArray().map(draw).join(" ");
  const columns = main.find("tr").filter((_, tr) => $(tr).children("th").length > 1 && !$(tr).children("td").length).first().children("th");
  return {
    title: nameless(wordsOf($("h1").first())),
    columns: columns.toArray().map((th) => nameless(wordsOf($(th)))),
    outline: outline.length > OUTLINE_LENGTH ? `${outline.slice(0, OUTLINE_LENGTH)}… cut here` : outline,
  };
}

/** The list page; a text for the assistant when Wilma doesn't show it. */
export async function decisionsPage(session: WilmaSession): Promise<{ page: Page; forms: NewForm[] } | string> {
  let page: Page;
  try {
    page = await readPage(session, "/decisions");
  } catch (err) {
    // The library has checked that the session is alive before it says 403
    if (err instanceof APIError && (err.status === 403 || err.status === 404)) {
      return `This Wilma doesn't show "Applications and decisions" (Hakemukset ja päätökset) for this child to this account (HTTP ${err.status}).`;
    }
    throw err;
  }
  if (new URL(page.url).pathname.replace(/\/$/, "") !== session.getPrefixedPath("/decisions")) {
    return "Wilma showed another page instead of \"Applications and decisions\" (Hakemukset ja päätökset), so there's no answer. The user can look in Wilma.";
  }
  return { page, forms: newForms(page, session) };
}

/** The page's one list. Null when there's none that's understood, or two: it isn't known what each holds, or whether a row is in both. */
function readList({ $ }: Page): { rows: Listed[]; unread: number; saysEmpty: boolean } | null {
  const lists = $("table").toArray().map((el) => readTable($, $(el))).filter((list) => list !== null);
  if (lists.length) return lists.length === 1 ? { ...lists[0], saysEmpty: false } : null;
  const saysEmpty = $("main p, main div, main td").toArray().some((el) => sameName(wordsOf($(el)), EMPTY));
  return saysEmpty ? { rows: [], unread: 0, saysEmpty } : null;
}

/** Whether a name on the list is this form's: the same, or after a short code, such as "A1 Exemption from schoolwork" (seen in Helsinki). */
const isNamed = (listed: string, form: string) => sameName(listed, form) || sameName(listed.replace(/^[a-zåäö]{1,2}\d{1,2} /i, ""), form);

/**
 * How many applications on this form wait for a decision. Null when the page
 * isn't sure to show them all, or offers another form that's named so with a
 * code: then it isn't known whose a row is.
 */
export function undecided({ page, forms }: { page: Page; forms: NewForm[] }, form: string): number | null {
  const list = readList(page);
  if (!list || list.unread || !page.whole) return null;
  if (forms.some((f) => !sameName(f.name, form) && isNamed(f.name, form))) return null;
  return list.rows.filter(({ row, waiting }) => waiting && isNamed(row.form, form)).length;
}

export async function applicationsWith(access: Access, { student }: z.infer<typeof applicationsSchema>): Promise<CallToolResult> {
  const { who, session } = await childOf(access, student);
  const found = await decisionsPage(session);
  if (typeof found === "string") return textResult(found, true);
  const { page, forms } = found;
  const notes: string[] = [];

  const list = readList(page);
  const { rows, unread, saysEmpty } = list ?? { rows: [], unread: 0, saysEmpty: false };
  const known = list !== null;
  if (!known) notes.push("The page's list wasn't understood, so this child may have applications and decisions that aren't here. The user can look in Wilma.");
  else if (saysEmpty) notes.push(`Wilma says: "${EMPTY}"`);
  else if (!rows.length && !unread && page.whole) notes.push("Wilma's list has no rows.");
  if (unread) notes.push(`${unread} ${unread === 1 ? "row wasn't" : "rows weren't"} understood and ${unread === 1 ? "is" : "are"} left out. The user can look in Wilma.`);
  if (!page.whole) notes.push("The page ended in the middle, so something may be missing. It can be asked for again.");
  if (!forms.length) notes.push("No links to new applications were found, which doesn't mean that Wilma offers none.");

  return json({
    student: who,
    // An empty list only when it's sure that there are none
    ...(known && (rows.length || (!unread && page.whole)) ? { applications: rows.map(({ row, waiting }) => ({ ...row, ...(waiting && page.whole ? { waiting } : {}) })) } : {}),
    ...(forms.length ? { newForms: forms.map((f) => f.name) } : {}),
    ...(notes.length ? { notes } : {}),
    ...(known && !unread ? {} : { page: layout(page, (await access.students()).map((s) => s.name)) }),
  });
}
