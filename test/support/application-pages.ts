/**
 * Made-up pages for "Applications and decisions" (Hakemukset ja päätökset).
 * Built like Wilma's own in Helsinki (December 2026), the empty page like the
 * picture in a school's guide. The people, the
 * numbers and the keys are invented.
 */
export const LEAVE_ID = "41";

/** The leave form as Helsinki numbers it, in English and in Finnish: the one that the server knows by its numbers */
export const HELSINKI = { host: "helsinki.inschool.fi", id: "618", finnishId: "314", fields: ["pfield70", "pfield71", "pfield72", "pfield7"] as Fields };
/** The names of the first day, the last day, the reason and the guardian */
type Fields = [string, string, string, string];

const COOKIES = '<div id="cookie-policy-modal" hidden="true"><table class="cookie-policy-table"><thead><tr><th>Cookie name</th><th>Provider</th></tr></thead><tbody><tr><td>Wilma2SID</td><td>Wilma</td></tr></tbody></table><table class="cookie-policy-table"><thead><tr><th>Cookie name</th><th>Purpose</th></tr></thead><tbody><tr><td>Wilma2LoginID</td><td>Login</td></tr></tbody></table></div>';

const page = (body: string, lang = "en") => `<!DOCTYPE html>
<html lang="${lang}"><head><title>Wilma</title></head><body>
<nav class="navbar"><ul class="nav navbar-nav nav-tabs"><li class="active"><a href="/!101/decisions" data-path="/decisions">Applications and Decisions</a></li></ul>
<form action="/logout" method="post" id="logout-form"><input type="hidden" name="formkey" value="page-key"></form></nav>
${body}${COOKIES}</body></html>`;

/** One "New application" link: the form's number, its name, the school's number. */
export const newLink = (child: string, id: string, name: string, sid = "5") => `<li><a href="/!${child}/forms/${id}/new?sid=${sid}">${name}</a></li>`;

export const menu = (child: string, names: [id: string, name: string, sid?: string][]) =>
  `<div class="dropdown"><a href="" data-toggle="dropdown">New application</a><ul class="dropdown-menu">${names.map((n) => newLink(child, ...n)).join("")}</ul></div>`;

export const FORMS: [string, string][] = [
  ["40", "Application for after-school activities"],
  [LEAVE_ID, "Exemption from schoolwork"],
  ["42", "Interruption of compulsory education for a fixed period of time"],
];

export const HEAD = ["School", "Application", "Application date", "Decision", "Decision date", "Decision valid"];
export const FINNISH_HEAD = ["Koulu", "Hakemus", "Hakemuksen pvm", "Päätös", "Päätöksen pvm", "Päätöksen voimassaolo"];

export const table = (rows: string[][], head: string[] = HEAD) =>
  `<div class="table-responsive"><table class="datatable table index-table allow-printlink" data-multifilter="true" data-sortable="true"><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead>
<tbody>${rows.map((r, i) => `<tr${i % 2 ? "" : ' class="odd"'}>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("\n")}</tbody></table></div>`;

const view = (id: number, words: string) => `<a href="/!101/decisions/students/7001/view/${id}">${words}</a>`;
/** What Wilma has under "Decision" while an application waits: a link without words (Helsinki, December 2026) */
export const NO_DECISION = view(9003, "");
/**
 * Waiting, decided, and decided by the school without an application, built
 * as seen. The leave form's name has a short code before it (here an invented
 * one), and is a link while the application waits.
 */
export const ROWS = [
  ["Kalevan koulu", view(9003, "A1 Exemption from <b>schoolwork</b>"), "20.12.2026", NO_DECISION, "", ""],
  ["Kalevan koulu", "A1 Exemption from schoolwork", "03.09.2026", view(9002, "Exemption granted"), "04.09.2026", "14.9.2026 – 15.9.2026"],
  ["Kalevan koulu", "", "", view(9001, "Finnish as a second language"), "10.08.2025", "11.8.2025 –"],
];

/** The same in Finnish. Seen: the leave form's name, the headings, and a decided application without its date. The other names are made up. */
export const FINNISH_FORMS: [string, string][] = [
  ["40", "Hakemus iltapäivätoimintaan"],
  [LEAVE_ID, "Lyhytaikainen poissaolo koulutyöstä"],
  ["42", "Oppivelvollisuuden keskeyttäminen määräajaksi"],
];
export const FINNISH_ROWS = ROWS.map((row) => row.map((cell) => cell.replace(/Exemption from (<b>)?schoolwork(<\/b>)?/, "Lyhytaikainen poissaolo koulutyöstä").replace("Exemption granted", "Myönnetty").replace("Finnish as a second language", "Suomi toisena kielenä"))).concat([
  ["Kalevan koulu", "Hakemus iltapäivätoimintaan", "", view(9000, "Myönnetty"), "02.05.2025", "11.8.2025 –"],
]);

/** Swedish: made up, nobody has seen it */
export const SWEDISH = {
  name: "Kortvarig frånvaro från skolarbetet",
  labels: ["Frånvaron börjar", "Frånvaron slutar"] as [string, string],
  reasonLabel: "Orsak till frånvaron",
  guardianLabel: "Blankettens ifyllare",
  heading: "Anvisningar",
};

export interface ListPage {
  child?: string;
  finnish?: boolean;
  body?: string;
  forms?: [string, string, string?][];
  /** Stands above the list */
  above?: string;
}
const tabs = (child: string) =>
  `<ul class="nav nav-tabs nav-tabs-primary"><li class="active"><a href="/!${child}/decisions">All</a></li><li><a href="/!${child}/decisions/nodecision">Unreviewed applications</a></li><li><a href="/!${child}/decisions/applications">All applications</a></li><li><a href="/!${child}/decisions/combined">Decisions</a></li></ul>`;

export const listPage = ({ child = "101", finnish = false, body = finnish ? table(FINNISH_ROWS, FINNISH_HEAD) : table(ROWS), forms = finnish ? FINNISH_FORMS : FORMS, above = "" }: ListPage = {}) =>
  page(`<div class="container-fluid"><div class="action-buttons">${menu(child, forms)}</div>${tabs(child)}${above}<h1 class="sr-only">${finnish ? "Hakemukset ja päätökset" : "Applications and Decisions"}</h1><main id="main-content">${body}</main></div>`, finnish ? "fi" : "en");

export interface FormPage {
  child?: string;
  id?: string;
  name?: string;
  /** Finnish labels */
  finnish?: boolean;
  /** Put into the form, after its own fields */
  extra?: string;
  editid?: string;
  formid?: string;
  sid?: string;
  checkcode?: string;
  guardian?: string;
  first?: string;
  last?: string;
  reason?: string;
  labels?: [string, string];
  fields?: Fields;
  reasonLabel?: string;
  guardianLabel?: string;
  /** The first panel's heading */
  heading?: string;
  buttons?: string;
  /** Above the form, such as an error */
  above?: string;
  actionChild?: string;
  /** No field is marked as required */
  optional?: boolean;
}

export function leavePage(o: FormPage = {}): string {
  const { child = "101", id = LEAVE_ID, finnish = false, guardian = "Liisa Virtanen" } = o;
  const [first, last] = o.labels ?? (finnish ? ["Poissaolo alkaa", "Poissaolo päättyy"] : ["First day of absence ", "Last day of absence"]);
  const [firstName, lastName, reasonName, guardianName] = o.fields ?? ["pfield901", "pfield902", "pfield903", "pfield904"];
  const group = (inner: string, required = false) => `<div class="form-group col-lg-3${required && !o.optional ? " required" : ""}">${inner}</div>`;
  const label = (text: string, name: string) => `<label class="secondary-text ellipsis-tooltip" for="f-${name}">${text}</label>`;
  const date = (text: string, name: string, value = "") =>
    group(`${label(text, name)}<div class="datepick-wrapper"><input class="form-control date" data-type="date" type="text" size="14" maxlength="10" name="${name}" id="f-${name}" value="${value}"></div>`, true);
  return page(
    `<div id="alerts" class="container">${o.above ?? ""}</div><h1 class="sr-only">${o.name ?? (finnish ? "Lyhytaikainen poissaolo koulutyöstä" : "Exemption from schoolwork")}</h1><main id="main-content">
<form class="form-common dock" action="/!${o.actionChild ?? child}/forms/${id}/new" method="post">
<input type="hidden" name="formkey" value="page-key"><input type="hidden" name="checkcode" value="${o.checkcode ?? "A1B2"}">
<input type="hidden" name="formid" id="formid" value="${o.formid ?? id}"><input type="hidden" name="editid" id="EditId" value="${o.editid ?? "0"}"><input type="hidden" name="sid" value="${o.sid ?? "5"}">
<div class="panel"><div class="panel-body"><h1>${o.heading ?? (finnish ? "Ohjeet" : "Instructions")}</h1><div class="row">${group('<div class="paragraphs"><p>Use this form to apply for an absence.</p><p>Ask the teacher for the homework.</p></div>')}</div></div></div>
<div class="panel"><div class="panel-body"><h1>${finnish ? "Oppilaan tiedot" : "Pupil’s information"}</h1><div class="row">
${group(`${label("Pupil", "pfield2")}<div id="f-pfield2">Virtanen Aino</div>`)}
${group('<label><p>Date of birth:</p></label><div class="paragraphs"><p>1.2.2018</p></div>')}
${group('<label><p>Address:</p></label><div class="paragraphs"><p>Keksitty katu 1</p></div>')}
${group('<div class="paragraphs"><p>00000 KEKSILÄ</p></div>')}
${group('<label><p>Homeroom teacher:</p></label><div class="paragraphs"><p>Korhonen Sari</p></div>')}</div></div></div>
<div class="panel"><div class="panel-body"><h1>${finnish ? "Hakemus" : "Application"}</h1><div class="row">
${group(`${label("Application date", "pfield60")}<div id="f-pfield60">15.10.2026</div>`)}
${date(first, firstName, o.first)}${date(last, lastName, o.last)}
${group(`${label(o.reasonLabel ?? (finnish ? "Poissaolon syy" : "Reason for absence"), reasonName)}<textarea name="${reasonName}" id="f-${reasonName}" rows="4" maxlength="20000">${o.reason ?? ""}</textarea><span class="memocharcount">0 / 20000</span>`, true)}
${group(`${label(o.guardianLabel ?? (finnish ? "Lomakkeen täyttäjä" : "Name of the guardian applying"), guardianName)}<input class="form-control text-field" type="text" maxlength="20000" name="${guardianName}" id="f-${guardianName}" value="${guardian}"><input type="hidden" name="" id="f-${guardianName}__default" value="${guardian}">`, true)}
${o.extra ?? ""}</div></div></div>
<div class="form-buttons">${o.buttons ?? `<input type="submit" class="btn btn-primary" name="savebtn" value="${finnish ? "Tallenna tiedot" : "Save"}"><input type="submit" class="btn btn-default" name="cancelbtn" value="${finnish ? "Peruuta" : "Cancel"}">`}</div></form></main>`,
    finnish ? "fi" : "en",
  );
}
