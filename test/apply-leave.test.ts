import { finnishIsoString } from "@wilm-ai/wilma-client/core";
import { describe, expect, it, vi } from "vitest";
import { applyLeaveSchema, applyLeaveWith, forChild } from "../src/leave.js";
import { Vault, type VaultStorage } from "../src/vault.js";
import { FINNISH_HEAD, FINNISH_ROWS, FORMS, HEAD, HELSINKI, LEAVE_ID, NO_DECISION, ROWS, SWEDISH, leavePage, listPage, table, type FormPage } from "./support/application-pages.js";
import { wilmaPages, type Answer } from "./support/wilma-pages.js";

const text = (r: { content: unknown }) => (r.content as { text: string }[])[0].text;
const PATH = `/!101/forms/${LEAVE_ID}/new`;
const NOON = new Date("2027-01-04T10:00:00Z");
const ARGS = { student: "Aino", form: "Exemption from schoolwork", from: "2027-01-07", to: "2027-01-08", reason: "Matka isovanhempien luo", guardian: "Liisa Virtanen" };
type Args = typeof ARGS & { looked_after?: string };

/** What Wilma shows after it saved the form */
const SAVED: FormPage = { editid: "777", first: "07.01.2027", last: "08.01.2027", reason: "Matka isovanhempien luo" };
/** As seen: a short code before the form's name, and nothing after the date */
const WAITING = ["Kalevan koulu", "A1 Exemption from schoolwork", "04.01.2027", NO_DECISION, "", ""];
const oneMore = listPage({ body: table([WAITING, ...ROWS]) });

function vaultAt(now: () => Date) {
  const raw = new Map<string, unknown>();
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const storage: VaultStorage = {
    get: async <T>(key: string) => (await tick(), raw.get(key) as T | undefined),
    put: async <T>(key: string, value: T) => void (await tick(), raw.set(key, value)),
    delete: async (key: string) => (await tick(), raw.delete(key)),
    list: async <T>({ prefix }: { prefix: string }) => new Map([...raw].filter(([k]) => k.startsWith(prefix))) as Map<string, T>,
  };
  return new Vault(storage, { encryptionKey: "a".repeat(64) }, () => now().getTime());
}

interface Setup {
  /** Wilma's answer to the form */
  answer?: Answer | (() => Answer);
  /** The list once the form has reached Wilma */
  after?: Answer;
  page?: FormPage | string;
  list?: Answer;
  now?: Date;
  host?: string;
}

/** A Wilma that's asked again and again, and a server that remembers */
function school(setup: Setup = {}) {
  const at = { now: NOON, answer: leavePage(SAVED) as Answer | (() => Answer), after: undefined as Answer | undefined, page: {} as FormPage | string, list: listPage() as Answer, ...setup };
  const sent: [string, string][][] = [];
  const { access, requests } = wilmaPages((route, body) => {
    if (route.startsWith("POST")) {
      sent.push([...new URLSearchParams(body)] as [string, string][]);
      return typeof at.answer === "function" ? at.answer() : at.answer;
    }
    if (route.endsWith("/decisions")) return sent.length && at.after !== undefined ? at.after : route.includes("!101") ? at.list : listPage({ child: "102" });
    if (route.includes("/forms/")) return typeof at.page === "string" ? at.page : leavePage(route.includes("!101") ? at.page : { child: "102" });
    return undefined;
  }, setup.host);
  const vault = vaultAt(() => at.now);
  const apply = async (args: Partial<Args> = {}) => {
    const all = { ...ARGS, ...args };
    const result = await forChild(all.student, vault, (about) =>
      // As withAccess answers what goes wrong before anything is sent
      applyLeaveWith(access, vault, all, about, () => at.now).catch((err: Error) => ({ content: [{ type: "text" as const, text: err.message }], isError: true })),
    );
    const said = text(result);
    return { result, said, data: said.startsWith("{") ? JSON.parse(said) : null };
  };
  return { at, sent, requests, vault, apply };
}

const posts = (requests: string[]) => requests.filter((r) => r.startsWith("POST"));
const UNKNOWN = /may have gone through: don't send it again.*Hakemukset ja päätökset/s;

describe("applying for leave", () => {
  it("sends the form that Wilma gave with the days, the reason and the save button, once", async () => {
    const { apply, sent, requests } = school();
    const { result, data } = await apply();
    expect(result.isError).toBeFalsy();
    expect(data).toEqual({
      student: { studentNumber: "101", name: "Virtanen Aino" },
      done: true,
      form: "Exemption from schoolwork",
      from: "2027-01-07",
      to: "2027-01-08",
      reason: "Matka isovanhempien luo",
      guardian: "Liisa Virtanen",
      seen: "Wilma saved it, and showed it with these days and this reason.",
    });
    expect(sent).toEqual([[
      ["formkey", "page-key"],
      ["checkcode", "A1B2"],
      ["formid", LEAVE_ID],
      ["editid", "0"],
      ["sid", "5"],
      ["pfield901", "07.01.2027"],
      ["pfield902", "08.01.2027"],
      ["pfield903", "Matka isovanhempien luo"],
      ["pfield904", "Liisa Virtanen"],
      ["savebtn", "Save"],
    ]]);
    expect(requests).toEqual(["GET /!101/decisions", `GET ${PATH}?sid=5`, `POST ${PATH}`]);
  });

  it("sends lines as a browser does, and knows them again", async () => {
    const { apply, sent, requests } = school({ answer: leavePage({ ...SAVED, reason: "Matka &amp; häät\n\n&lt;b>Kuopio&lt;/b> &#128512;" }) });
    const { data } = await apply({ reason: "  Matka & häät\n\n<b>Kuopio</b> 😀\n" });
    expect(sent[0].find(([name]) => name === "pfield903")![1]).toBe("Matka & häät\r\n\r\n<b>Kuopio</b> 😀");
    expect(data.done).toBe(true);
    expect(requests).toHaveLength(3);
  });

  it("reads the days that Wilma shows without zeros", async () => {
    const { apply } = school({ answer: leavePage({ ...SAVED, first: "7.1.2027", last: "8.1.2027" }) });
    expect((await apply()).data.seen).toMatch(/^Wilma saved it/);
  });

  it("finds a new application on the list when the answer doesn't show it", async () => {
    const { apply, requests } = school({ answer: { status: 303, location: "/!101/decisions" }, after: oneMore });
    const { data } = await apply();
    expect(data).toMatchObject({ done: true, from: "2027-01-07" });
    // It may be the other guardian's, and the list has no days
    expect(data.seen).toMatch(/one more application on this form.*doesn't show the days.*check/s);
    expect(posts(requests)).toHaveLength(1);
  });

  const named = (form: string, decision = NO_DECISION, forms = FORMS) => ({ answer: leavePage(), after: listPage({ forms, body: table([["Kalevan koulu", form, "04.01.2027", decision, "", ""], ...ROWS]) }) });

  it.each(["Exemption from schoolwork", "A1 Exemption from schoolwork", "b12  exemption from schoolwork"])("knows the form on the list as %s", async (name) => {
    expect((await school(named(name)).apply()).data?.seen).toMatch(/one more application/);
  });

  it.each([
    "Exemption from schoolwork, over 5 days",
    "A1 Exemption from schoolwork, over 5 days",
    "Interruption and exemption from schoolwork",
    "No exemption from schoolwork",
    "A Exemption from schoolwork",
    "2027 Exemption from schoolwork",
    "A1 B2 Exemption from schoolwork",
    "A1Exemption from schoolwork",
    "A1",
  ])("doesn't take another name on the list for the form: %s", async (name) => {
    expect((await school(named(name)).apply()).said).toMatch(UNKNOWN);
  });

  it("doesn't count when Wilma offers another form that's named so, code and all", async () => {
    const forms: [string, string][] = [...FORMS, ["43", "B2 Exemption from schoolwork"]];
    for (const name of ["B2 Exemption from schoolwork", "A1 Exemption from schoolwork"]) {
      const { at, apply } = school(named(name, NO_DECISION, forms));
      at.list = listPage({ forms });
      expect((await apply()).said, name).toMatch(UNKNOWN);
    }
  });

  it("doesn't count one whose decision is a picture", async () => {
    expect((await school(named("A1 Exemption from schoolwork", '<img src="/no.png" alt="Hylätty">')).apply()).said).toMatch(UNKNOWN);
  });

  it("counts a list that was empty before", async () => {
    const empty = listPage({ body: "<p>Opiskelijalla ei ole hakemuksia tai päätöksiä.</p>" });
    const { apply } = school({ list: empty, answer: leavePage(), after: listPage({ body: table([WAITING]) }) });
    expect((await apply()).data?.done).toBe(true);
  });
});

describe("applying for leave on a Finnish Wilma", () => {
  const FORM = "Lyhytaikainen poissaolo koulutyöstä";
  const list = (...rows: string[][]) => listPage({ finnish: true, body: table([...rows, ...FINNISH_ROWS], FINNISH_HEAD) });
  const finnish = (answer: FormPage | Answer, after?: Answer) => {
    const page = typeof answer === "object" && !(answer instanceof Error) && !("status" in answer) ? leavePage({ finnish: true, ...(answer as FormPage) }) : (answer as Answer);
    const wilma = school({ list: listPage({ finnish: true }), page: { finnish: true }, answer: page, after });
    return { ...wilma, apply: (args: Partial<Args> = {}) => wilma.apply({ form: FORM, ...args }) };
  };

  it("sends it, and knows the saved form again", async () => {
    const { apply, sent } = finnish(SAVED);
    expect((await apply()).data).toMatchObject({ done: true, form: FORM, guardian: "Liisa Virtanen", seen: expect.stringMatching(/^Wilma saved it/) });
    expect(sent[0].slice(5)).toEqual([["pfield901", "07.01.2027"], ["pfield902", "08.01.2027"], ["pfield903", ARGS.reason], ["pfield904", "Liisa Virtanen"], ["savebtn", "Tallenna tiedot"]]);
  });

  it("finds it on the list", async () => {
    const { apply } = finnish({}, list(["Kalevan koulu", `A1 ${FORM}`, "04.01.2027", "", "", ""]));
    expect((await apply()).data).toMatchObject({ done: true, seen: expect.stringMatching(/one more application/) });
  });

  it("tells a refusal in Wilma's words", async () => {
    const { said } = await finnish({ above: '<div class="alert alert-danger">Tarkista päivämäärät</div>' }).apply();
    expect(said).toMatch(/Wilma refused it: .*Tarkista päivämäärät.*Nothing changed/);
  });

  it.each([
    ["the form comes back", {}],
    ["an error in a class that isn't known", { above: '<div class="virhe">Tarkista päivämäärät</div>' }],
    ["words that say it's saved, and no saved form", { above: '<div class="alert alert-success">Tallennettu</div>' }],
  ] as [string, FormPage][])("doesn't guess when %s", async (_what, page) => {
    const { apply, requests } = finnish(page);
    expect((await apply()).said).toMatch(UNKNOWN);
    expect((await apply()).said).toMatch(/looked_after/);
    expect(posts(requests)).toHaveLength(1);
  });

  it("doesn't guess either when the list is in words that it doesn't know", async () => {
    const { apply } = finnish({}, listPage({ finnish: true, body: "<p>Ei hakemuksia.</p>" }));
    expect((await apply()).said).toMatch(UNKNOWN);
  });
});

describe("applying for leave on the form that's known by its numbers", () => {
  const { host, fields } = HELSINKI;
  const NAMES = { en: "Exemption from schoolwork", fi: "Lyhytaikainen poissaolo koulutyöstä", sv: SWEDISH.name };
  const helsinki = (page: FormPage, name: string, more: { answer?: FormPage; after?: string; host?: string; id?: string } = {}) => {
    const id = more.id ?? (page.finnish ? HELSINKI.finnishId : HELSINKI.id);
    const list = (...rows: string[][]) => listPage({ forms: [["617", "Hakemus iltapäivätoimintaan"], [id, name]], body: table([...rows, ...ROWS], FINNISH_HEAD) });
    return school({
      host: more.host ?? host,
      page: leavePage({ id, fields, ...page }),
      list: list(),
      answer: leavePage({ id, fields, ...page, ...(more.answer ?? SAVED) }),
      after: more.after === undefined ? undefined : list(["Kalevan koulu", `A1 ${more.after}`, "04.01.2027", "", "", ""]),
    });
  };

  it.each([
    ["English", {}, NAMES.en, "618"],
    ["Finnish", { finnish: true }, NAMES.fi, "314"],
    ["Swedish", SWEDISH, NAMES.sv, "618"],
  ] as [string, FormPage, string, string][])("sends it in %s", async (_what, page, name, id) => {
    const { apply, sent, requests } = helsinki(page, name);
    expect((await apply({ form: name })).data).toMatchObject({ done: true, form: name, seen: expect.stringMatching(/^Wilma saved it/) });
    expect(sent[0].filter(([n]) => n.startsWith("pfield"))).toEqual([["pfield70", "07.01.2027"], ["pfield71", "08.01.2027"], ["pfield72", ARGS.reason], ["pfield7", "Liisa Virtanen"]]);
    expect(posts(requests)).toEqual([`POST /!101/forms/${id}/new`]);
    if (page.finnish) expect(sent[0].slice(-1)).toEqual([["savebtn", "Tallenna tiedot"]]);
  });

  // Seen in Helsinki: one child's form has another number and name in each language
  it.each([
    [{ finnish: true }, NAMES.fi, NAMES.en, "314"],
    [{}, NAMES.en, NAMES.fi, "618"],
  ] as [FormPage, string, string, string][])("takes the name in the other language, and says which form it sent: %j", async (page, now, shown, id) => {
    const { apply, requests } = helsinki(page, now);
    expect((await apply({ form: shown })).data).toMatchObject({ done: true, form: now });
    expect(posts(requests)).toEqual([`POST /!101/forms/${id}/new`]);
  });

  it.each([
    ["another form's name", "Hakemus iltapäivätoimintaan", undefined, host],
    ["a name that isn't known", "Leave", undefined, host],
    ["the other language's name where the number isn't known", NAMES.en, "700", host],
    ["the other language's name on another Wilma", NAMES.en, undefined, "school.example"],
  ])("sends nothing for %s", async (_what, form, id, on) => {
    const { apply, requests } = helsinki({ finnish: true }, NAMES.fi, { id, host: on });
    const { said } = await apply({ form });
    expect(said).toContain(`"${NAMES.fi}", not "${form}"`);
    expect(said).toMatch(/Nothing was sent to Wilma/);
    expect(posts(requests)).toEqual([]);
  });

  it("holds a second one back also when the form has got another number", async () => {
    const { at, apply, requests } = helsinki({}, NAMES.en, { answer: {} });
    expect((await apply({ form: NAMES.en })).said).toMatch(UNKNOWN);
    at.page = leavePage({ id: "314", fields, finnish: true });
    at.after = listPage({ finnish: true, forms: [["314", NAMES.fi]] });
    expect((await apply({ form: NAMES.fi })).said).toMatch(/isn't known whether Wilma took it.*looked_after/s);
    expect(posts(requests)).toHaveLength(1);
  });

  it.each([
    ["it was built anew", { ...SWEDISH, fields: ["pfield70", "pfield71", "pfield73", "pfield7"] }, host],
    ["it has a field more", { extra: '<input type="text" name="pfield74">' }, host],
    ["the days' labels are swapped", { labels: ["Last day of absence", "First day of absence"] }, host],
    ["another Wilma has other questions under its numbers", { labels: ["Hoito alkaa", "Hoito päättyy"], reasonLabel: "Erityisruokavalio", guardianLabel: "Osoite" }, "school.example"],
  ] as [string, FormPage, string][])("sends nothing when %s", async (_what, page, on) => {
    const { apply, requests } = helsinki(page, NAMES.en, { host: on });
    const { said } = await apply({ form: NAMES.en });
    expect(said).toMatch(/isn't built as this server knows it.*Nothing was sent to Wilma/);
    expect(posts(requests)).toEqual([]);
  });

  it("knows it on the list only by the name that Wilma's menu has", async () => {
    expect((await helsinki(SWEDISH, NAMES.sv, { answer: {}, after: NAMES.sv }).apply({ form: NAMES.sv })).data?.seen).toMatch(/one more application/);
    // The list has other words for it than the menu: it may be another form's
    expect((await helsinki({ finnish: true }, NAMES.fi, { answer: {}, after: NAMES.fi }).apply({ form: NAMES.en })).data).toMatchObject({ done: true, form: NAMES.fi });
    for (const form of [NAMES.fi, NAMES.en]) expect((await helsinki({ finnish: true }, NAMES.fi, { answer: {}, after: NAMES.en }).apply({ form })).said).toMatch(UNKNOWN);
  });
});

describe("when Wilma took the application but doesn't show it", () => {
  const form = (page: FormPage = {}) => leavePage(page);
  it.each([
    ["the form comes back empty", { answer: form() }],
    ["the form comes back as it was sent, not saved", { answer: form({ ...SAVED, editid: "0" }) }],
    ["another application comes back", { answer: form({ ...SAVED, first: "09.01.2027" }) }],
    ["the last day is another", { answer: form({ ...SAVED, last: "09.01.2027" }) }],
    ["the reason is another", { answer: form({ ...SAVED, reason: "Matka" }) }],
    ["the guardian is another", { answer: form({ ...SAVED, guardian: "Pekka Virtanen" }) }],
    ["another child's application comes back", { answer: form({ ...SAVED, actionChild: "102" }) }],
    ["another form's application comes back", { answer: form({ ...SAVED, formid: "42" }) }],
    ["a saved form with an error", { answer: form({ ...SAVED, above: '<div class="alert alert-danger">Virhe</div>' }) }],
    ["two forms", { answer: form(SAVED) + form(SAVED) }],
    ["two forms that only together have what was sent", { answer: `${form({ ...SAVED, reason: "" })}`.replace("</form></main>", `</form><form action="${PATH}"><input name="formid" value="${LEAVE_ID}"><input name="pfield903" value="${SAVED.reason}"></form></main>`).replace(/<textarea[^>]*><\/textarea>/, "") }],
    ["a saved form with the name in two parts", { answer: form({ ...SAVED, guardian: "Liisa" }).replace("</form></main>", '<input name="pfield904" value="Virtanen"></form></main>') }],
    ["a saved form that's also another form's", { answer: form(SAVED).replace("</form></main>", '<input type="hidden" name="formid" value="42"></form></main>') }],
    ["a saved form with two numbers", { answer: form(SAVED).replace("</form></main>", '<input type="hidden" name="editid" value=""></form></main>') }],
    ["the saved form on a page that was cut short", { answer: form(SAVED).replace("</html>", "") }],
    ["an error on a page that was cut short", { answer: form({ above: '<div class="alert alert-danger">Virhe</div>' }).replace("</html>", "") }],
    ["an error beside no form", { answer: '<html><div class="alert-danger">Virhe</div></html>' }],
    ["a maintenance page", { answer: "<html><h1>Huoltokatko</h1></html>" }],
    ["an empty page", { answer: "" }],
    ["a redirect to the list, with no new row", { answer: { status: 303, location: "/!101/decisions" } }],
    ["a redirect to the front page", { answer: { status: 302, location: "/!101/" } }],
    ["HTTP 400", { answer: { status: 400 } }],
    ["HTTP 404", { answer: { status: 404 } }],
    ["HTTP 500 with the saved form", { answer: { status: 500, body: form(SAVED) } }],
    ["HTTP 503", { answer: { status: 503 } }],
    ["a lost connection", { answer: new TypeError("fetch failed") }],
    ["the list can't be read afterwards", { answer: form(), after: { status: 500 } }],
    ["the list is closed afterwards", { answer: form(), after: { status: 403 } }],
    ["the list is cut short afterwards", { answer: form(), after: oneMore.replace("</html>", "") }],
    ["the list has a row that isn't understood", { answer: form(), after: listPage({ body: table([WAITING, ["x"], ...ROWS]) }) }],
    ["the list wasn't understood before", { list: listPage({ body: "<ul><li>Hakemus</li></ul>" }), answer: form(), after: oneMore }],
    ["the new row is another form's", { answer: form(), after: listPage({ body: table([["Kalevan koulu", "Application for after-school activities", "04.01.2027", "", "", ""], ...ROWS]) }) }],
    ["the new row is a decision", { answer: form(), after: listPage({ body: table([["Kalevan koulu", "A1 Exemption from schoolwork", "04.01.2027", "Rejected", "04.01.2027", ""], ...ROWS]) }) }],
  ] as [string, Setup][])("says that it isn't known, and sends no second one: %s", async (_what, setup) => {
    const { at, apply, requests } = school(setup);
    const { result, said } = await apply();
    expect(result.isError).toBe(true);
    expect(said).toMatch(UNKNOWN);
    expect(said).toMatch(/isn't on the list.*may still have arrived/);
    expect(said).not.toMatch(/nothing (was )?(sent|changed)|try again|refused/i);
    at.after = undefined;
    expect((await apply()).said).toMatch(/isn't known whether Wilma took it.*This one wasn't sent/s);
    expect(posts(requests)).toHaveLength(1);
  });
});

describe("when Wilma refuses the application", () => {
  const no = '<div class="alert alert-danger">Tarkista päivät</div>';
  it.each([
    ["the form comes back unsaved, with an error", leavePage({ above: no }), /Tarkista päivät/],
    ["HTTP 403 while the session lives", { status: 403 }, /HTTP 403/],
    ["HTTP 429", { status: 429 }, /HTTP 429/],
  ] as [string, Answer, RegExp][])("says so, and lets a corrected one through: %s", async (_what, answer, expected) => {
    const { at, apply, requests } = school({ answer });
    const { result, said } = await apply();
    expect(result.isError).toBe(true);
    expect(said).toMatch(expected);
    expect(said).toMatch(/Wilma refused it.*Nothing changed/s);
    at.answer = leavePage(SAVED);
    expect((await apply()).data?.done).toBe(true);
    expect(posts(requests)).toHaveLength(2);
  });

  it("doesn't take an error that was there before for a refusal", async () => {
    const { apply } = school({ page: { above: no }, answer: leavePage({ above: no }) });
    expect((await apply()).said).toMatch(UNKNOWN);
  });
});

describe("what isn't sent", () => {
  async function refused(args: Partial<Args>, setup: Setup = {}, expected?: RegExp) {
    const { apply, requests } = school(setup);
    const { result, said } = await apply(args);
    expect(result.isError).toBe(true);
    expect(said).toMatch(/Nothing was sent to Wilma/);
    if (expected) expect(said).toMatch(expected);
    expect(posts(requests)).toEqual([]);
    return { said, requests, apply };
  }

  it.each([
    ["a day that doesn't exist", { from: "2027-02-28", to: "2027-02-30" }, /2027-02-30/],
    ["a first day that doesn't exist", { from: "2027-02-29", to: "2027-03-01" }, /2027-02-29/],
    ["a month that doesn't exist", { from: "2027-01-07", to: "2027-13-01" }, /2027-13-01/],
    ["a last day before the first", { from: "2027-01-08", to: "2027-01-07" }, /before/],
    ["a day that's gone", { from: "2027-01-03" }, /today is 2027-01-04/],
    ["more than a month", { from: "2027-01-07", to: "2028-01-08" }, /31 days/],
    ["32 days", { from: "2027-01-07", to: "2027-02-07" }, /31 days/],
    ["no reason", { reason: " \n " }, /reason/],
    ["hidden characters", { reason: "Matka\u0000" }, /characters/],
    ["half a character", { reason: "Matka \ud83d" }, /characters/],
  ] as [string, Partial<Args>, RegExp][])("%s", async (_what, args, expected) => {
    expect((await refused(args, {}, expected)).requests).toEqual([]);
  });

  it.each([
    ["the last minutes of the day", "2027-01-04T21:59:00Z", "2027-01-04", true],
    ["the first minutes of the next", "2027-01-04T22:01:00Z", "2027-01-04", false],
    ["the last minutes in summer", "2027-06-01T20:59:00Z", "2027-06-01", true],
    ["the first minutes in summer", "2027-06-01T21:01:00Z", "2027-06-01", false],
  ])("counts days in Finland: %s", async (_what, now, from, ok) => {
    const { apply, requests } = school({ now: new Date(now) });
    await apply({ from, to: from });
    expect(posts(requests)).toHaveLength(ok ? 1 : 0);
  });

  it("takes 31 days, and one", async () => {
    for (const [from, to] of [["2027-01-07", "2027-02-06"], ["2027-01-07", "2027-01-07"]]) {
      const { apply, requests } = school();
      await apply({ from, to });
      expect(posts(requests)).toHaveLength(1);
    }
  });

  it.each([
    ["another form's name", { form: "Application for after-school activities" }, {}, /"Exemption from schoolwork", not "Application for after-school activities"/],
    ["another guardian", { guardian: "Pekka Virtanen" }, {}, /Liisa Virtanen, not Pekka Virtanen/],
    ["no guardian on the form", {}, { page: { guardian: "" } }, /guardian's name/],
    ["a reason that's too long for the form", { reason: "Matka isovanhempien luo" }, { page: leavePage().replace('rows="4" maxlength="20000"', 'rows="4" maxlength="10"') }, /10 characters/],
    ["a form with a field more", {}, { page: { extra: '<div class="required"><label for="f-x">Diet</label><input type="text" name="pfield905" id="f-x"></div>' } }, /isn't built as this server knows/],
    ["a saved application instead of a new one", {}, { page: { editid: "777" } }, /isn't a new application/],
    ["a form that was cut short", {}, { page: leavePage().replace("</html>", "") }, /ended before its end/],
    ["both days in one field", {}, { page: leavePage().replace('name="pfield902"', 'name="pfield901"') }, /same name/],
    ["another child's form", {}, { page: { actionChild: "102" } }, /didn't show the leave form/],
    ["two leave forms", {}, { list: listPage({ forms: [[LEAVE_ID, "Exemption from schoolwork", "5"], [LEAVE_ID, "Exemption from schoolwork", "6"]] }) }, /2 leave forms/],
    ["no leave form", {}, { list: listPage({ forms: [FORMS[0]] }) }, /doesn't know which/],
    ["a list that was cut short, perhaps before a second leave form", {}, { list: listPage().replace("</html>", "") }, /ended before its end/],
    ["a list without links", {}, { list: listPage({ forms: [] }) }, /No links/],
    ["a list that Wilma doesn't show", {}, { list: { status: 403 } }, /doesn't show/],
  ] as [string, Partial<Args>, Setup, RegExp][])("%s", async (_what, args, setup, expected) => {
    const { apply } = await refused(args, setup, expected);
    // And it isn't remembered as sent
    expect((await apply(args)).said).not.toMatch(/looked_after/);
  });

  it("anything with an argument that the tool doesn't have", () => {
    expect(applyLeaveSchema.safeParse(ARGS).success).toBe(true);
    expect(applyLeaveSchema.safeParse({ ...ARGS, details: "Two trips" }).success).toBe(false);
    expect(applyLeaveSchema.safeParse({ ...ARGS, reason: "a".repeat(2001) }).success).toBe(false);
    expect(applyLeaveSchema.safeParse({ ...ARGS, from: "7.1.2027" }).success).toBe(false);
  });
});

describe("leave for siblings", () => {
  const EETU = `/!102/forms/${LEAVE_ID}/new`;
  /** Wilma saves each child's form, and shows it */
  const both = () => {
    const wilma = school();
    wilma.at.answer = () => leavePage({ ...SAVED, child: wilma.requests.at(-1)!.includes("!102") ? "102" : "101" });
    return wilma;
  };

  it("sends the same days for each on the same day", async () => {
    const { apply, requests } = both();
    for (const student of ["Aino", "Eetu"]) expect((await apply({ student })).data).toMatchObject({ student: { name: `Virtanen ${student}` }, done: true });
    expect(posts(requests)).toEqual([`POST ${PATH}`, `POST ${EETU}`]);
  });

  it("sends the second one's also when nobody knows what became of the first's", async () => {
    const { at, apply, requests } = both();
    const saved = at.answer;
    at.answer = leavePage();
    expect((await apply()).said).toMatch(UNKNOWN);
    at.answer = saved;
    expect((await apply({ student: "Eetu" })).data).toMatchObject({ student: { name: "Virtanen Eetu" }, done: true });
    // The first one's is still held back
    expect((await apply()).said).toMatch(/isn't known whether Wilma took it/);
    expect(posts(requests)).toHaveLength(2);
  });

  it("sends both when they come together, once each", async () => {
    const { apply, requests } = both();
    const answers = await Promise.all(["Aino", "Eetu", "Aino", "Eetu"].map((student) => apply({ student })));
    expect(answers.filter((a) => a.data?.done).map((a) => a.data.student.name).sort()).toEqual(["Virtanen Aino", "Virtanen Eetu"]);
    expect(posts(requests).sort()).toEqual([`POST ${PATH}`, `POST ${EETU}`].sort());
  });

  it.each([
    ["it may have gone through", { answer: leavePage() }, {}, "Virtanen Aino"],
    ["Wilma refused it", { answer: { status: 403 } }, {}, "Virtanen Aino"],
    ["the agreed guardian is another", {}, { guardian: "Pekka Virtanen" }, "Virtanen Aino"],
    ["the days are wrong", {}, { to: "2027-01-01" }, "Aino"],
    ["the child is called by number", { answer: leavePage() }, { student: "101" }, "Virtanen Aino"],
  ] as [string, Setup, Partial<Args>, string][])("names the child in the answer when %s", async (_what, setup, args, name) => {
    const { said } = await school(setup).apply(args);
    expect(said.startsWith(`Leave for ${name}: `), said).toBe(true);
  });

  it("says that nothing was sent when Wilma can't be read before, once", async () => {
    const { said } = await school({ list: { status: 500 } }).apply();
    expect(said).toMatch(/^Leave for Virtanen Aino: .*500.* Nothing was sent to Wilma\.$/);
    expect(await forChild("Aino", vaultAt(() => NOON), async () => ({ content: [{ type: "text", text: "Nothing was sent; try again later." }], isError: true }))).toMatchObject({
      content: [{ text: "Leave for Aino: Nothing was sent; try again later." }],
    });
  });
});

describe("a second application", () => {
  const AT = "2027-01-04T12:00:00+02:00";
  const later = (minutes: number) => new Date(NOON.getTime() + minutes * 60_000);

  it("isn't sent for the same child on the same day, unless the user has looked in Wilma", async () => {
    const { at, apply, requests } = school();
    await apply();
    at.now = later(5);
    const second = { from: "2027-01-20", to: "2027-01-20", reason: "Hautajaiset" };
    const { result, said } = await apply(second);
    expect(result.isError).toBe(true);
    expect(said).toMatch(/This server sent an application.*This one wasn't sent.*look in Wilma/s);
    expect(said).toContain(`looked_after "${AT}"`);
    expect(posts(requests)).toHaveLength(1);

    at.answer = leavePage({ ...SAVED, first: "20.01.2027", last: "20.01.2027", reason: "Hautajaiset" });
    expect((await apply({ ...second, looked_after: AT })).data).toMatchObject({ done: true, from: "2027-01-20" });
    expect(posts(requests)).toHaveLength(2);
    // Having looked counts for one application only
    at.now = later(6);
    expect((await apply({ ...second, looked_after: AT })).said).toContain('looked_after "2027-01-04T12:05:00+02:00"');
    expect(posts(requests)).toHaveLength(2);
  });

  it("goes through the next day in Finland, and for another child", async () => {
    const { at, apply, requests } = school();
    await apply();
    await apply({ student: "Eetu" });
    expect(posts(requests)).toEqual([`POST ${PATH}`, `POST /!102/forms/${LEAVE_ID}/new`]);
    at.now = new Date("2027-01-04T21:59:00Z");
    expect((await apply()).said).toMatch(/looked_after/);
    at.now = new Date("2027-01-04T22:01:00Z");
    expect((await apply()).data?.done).toBe(true);
  });

  it("isn't sent days later either while nobody knows what became of the first", async () => {
    const { at, apply, requests } = school({ answer: leavePage() });
    await apply();
    at.now = new Date("2027-01-06T10:00:00Z");
    at.answer = leavePage(SAVED);
    expect((await apply()).said).toMatch(/isn't known whether Wilma took it/);
    expect(posts(requests)).toHaveLength(1);
    expect((await apply({ looked_after: AT })).data?.done).toBe(true);
  });

  it("is still held back after one in between that Wilma refused", async () => {
    const { at, apply, requests } = school();
    await apply();
    at.now = later(5);
    at.answer = { status: 403 };
    expect((await apply({ looked_after: AT })).said).toMatch(/refused/);
    expect((await apply()).said).toContain(`looked_after "${AT}"`);
    expect(posts(requests)).toHaveLength(2);
  });

  it("takes an empty looked_after, as assistants send one, for none", async () => {
    const { apply, requests } = school();
    expect((await apply({ looked_after: "" })).data?.done).toBe(true);
    expect((await apply({ looked_after: " " })).said).toMatch(/This server sent an application/);
    expect(posts(requests)).toHaveLength(1);
  });

  it("isn't sent with a time that no answer gave", async () => {
    const { at, apply, requests } = school();
    expect((await apply({ looked_after: AT })).said).toMatch(/leave looked_after out. Nothing was sent/);
    await apply();
    at.now = new Date("2027-01-06T10:00:00Z");
    expect((await apply({ looked_after: "2027-01-04T12:01:00+02:00" })).result.isError).toBe(true);
    expect(posts(requests)).toHaveLength(1);
  });

  it("isn't sent by two calls at the same time, also when the user has looked", async () => {
    const { at, apply, requests } = school();
    const answers = await Promise.all([apply(), apply(), apply()]);
    expect(answers.filter((a) => a.data?.done)).toHaveLength(1);
    expect(posts(requests)).toHaveLength(1);
    at.now = later(1);
    await Promise.all([1, 2, 3].map(() => apply({ looked_after: AT })));
    expect(posts(requests)).toHaveLength(2);
  });

  it("isn't sent by two calls in the second that the first was sent", async () => {
    const { apply, requests } = school();
    await apply();
    await apply({ looked_after: AT });
    await apply({ looked_after: AT });
    expect(posts(requests)).toHaveLength(1);
  });

  /** Turns taken one after another, each naming the one before, as after a look in Wilma */
  async function turns(count: number) {
    let now = NOON;
    const vault = vaultAt(() => now);
    const at: string[] = [];
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      now = later(i);
      const claim = await vault.claimLeave("aino", 0, at.at(-1));
      if (!claim.ok) throw new Error("no turn");
      ids.push(claim.id);
      at.push(finnishIsoString(now));
    }
    now = later(count);
    return { vault, at, setNow: (to: Date) => (now = to), settle: (i: number, sent: boolean) => vault.settleLeave("aino", ids[i], sent), next: () => vault.claimLeave("aino", 0) };
  }

  it("isn't let go by an earlier one that ends late", async () => {
    for (const sent of [true, false]) {
      const { at, settle, next } = await turns(2);
      await settle(0, sent);
      expect(await next()).toMatchObject({ ok: false, last: { at: at[1], sent: false } });
    }
  });

  it("is held back by the first one when two after it were refused, in any order", async () => {
    for (const order of [[1, 2], [2, 1]]) {
      const { at, settle, next } = await turns(3);
      await settle(0, true);
      for (const i of order) await settle(i, false);
      expect(await next(), `${order}`).toMatchObject({ ok: false, last: { at: at[0], sent: true } });
    }
  });

  it("is told that an earlier one was sent, also when that was known only after the next had begun, and is free the next day", async () => {
    const { at, setNow, settle, next } = await turns(2);
    await settle(0, true);
    await settle(1, false);
    expect(await next()).toMatchObject({ ok: false, last: { at: at[0], sent: true } });
    setNow(new Date("2027-01-05T10:00:00Z"));
    expect(await next()).toMatchObject({ ok: true });
  });

  it("isn't held back by what was refused before one that was sent", async () => {
    const { vault, at, setNow, settle, next } = await turns(3);
    await settle(2, true);
    // The earlier ones aren't kept any longer, and how they end changes nothing
    expect(await vault["storage"].get("leave:aino")).toEqual([{ id: expect.any(String), at: at[2], sent: true }]);
    await settle(1, false);
    expect(await next()).toMatchObject({ ok: false, last: { at: at[2], sent: true } });
    setNow(new Date("2027-01-05T10:00:00Z"));
    expect(await next()).toMatchObject({ ok: true });
  });

  it("doesn't change the answer when the vault can't note how the first ended", async () => {
    const { vault, apply } = school();
    vi.spyOn(vault, "settleLeave").mockRejectedValue(new Error("the vault restarted"));
    expect((await apply()).data?.done).toBe(true);
    // And holds the next one back
    expect((await apply()).said).toMatch(/isn't known whether Wilma took it/);
  });

  it.each(["forgotten", "replaced"])("isn't sent, nor noted, when the login was %s after the form was read", async (how) => {
    const { vault, apply, requests } = school();
    const claimLeave = vault.claimLeave.bind(vault);
    vi.spyOn(vault, "claimLeave").mockImplementationOnce(async (...args) => {
      await (how === "forgotten" ? vault.forgetLogin() : vault.saveLogin({ baseUrl: "https://school.example", username: "b", password: "pw" }, "{}", false));
      return claimLeave(...args);
    });
    const { said } = await apply();
    expect(said).toMatch(/login.*changed.*Nothing was sent to Wilma/s);
    expect(said).not.toMatch(/looked_after/);
    expect(posts(requests)).toHaveLength(0);
    expect((await apply()).data?.done).toBe(true);
  });

  it.each([true, false])("isn't let go when one from before Forget, begun in the same second, ends: sent %s", async (sent) => {
    const vault = vaultAt(() => NOON);
    const claim = async () => vault.claimLeave("aino", await vault.loginVersion());
    const before = await claim();
    await vault.forgetLogin();
    const after = await claim();
    if (!before.ok || !after.ok) throw new Error("no turn");
    await vault.settleLeave("aino", before.id, sent);
    expect(await claim()).toMatchObject({ ok: false, last: { sent: false } });
    await vault.settleLeave("aino", after.id, false);
    expect(await claim()).toMatchObject({ ok: true });
  });

  it("can be sent again once Forget has removed everything", async () => {
    const { vault, apply } = school();
    await apply();
    await vault.forgetLogin();
    expect((await apply()).data?.done).toBe(true);
  });
});
