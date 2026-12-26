import { describe, expect, it } from "vitest";
import { leaveFormWith } from "../src/leave.js";
import { FORMS, LEAVE_ID, leavePage, listPage, type FormPage, type ListPage } from "./support/application-pages.js";
import { wilmaPages } from "./support/wilma-pages.js";

const text = (r: { content: unknown }) => (r.content as { text: string }[])[0].text;
const FORM = `GET /!101/forms/${LEAVE_ID}/new?sid=5`;

async function form(page: FormPage | string = {}, menu: ListPage = {}) {
  const { access, requests } = wilmaPages((route) =>
    route === "GET /!101/decisions" ? listPage(menu) : route.startsWith("GET /!101/forms/") ? (typeof page === "string" ? page : leavePage(page)) : undefined,
  );
  const result = await leaveFormWith(access, { student: "Aino" });
  const said = text(result);
  return { result, said, requests, data: said.startsWith("{") ? JSON.parse(said) : null };
}

describe("the leave form", () => {
  it("shows what the form asks, found by its name on the list page", async () => {
    const { data, requests } = await form();
    expect(data).toEqual({
      student: { studentNumber: "101", name: "Virtanen Aino" },
      form: "Exemption from schoolwork",
      instructions: "Use this form to apply for an absence. Ask the teacher for the homework.",
      asks: [
        { label: "First day of absence", kind: "date", required: true },
        { label: "Last day of absence", kind: "date", required: true },
        { label: "Reason for absence", kind: "text", required: true, maxLength: 20000 },
        { label: "Name of the guardian applying", kind: "line", required: true, maxLength: 20000 },
      ],
      guardian: "Liisa Virtanen",
    });
    expect(requests).toEqual(["GET /!101/decisions", FORM]);
  });

  it("finds the form also when its link ends in a slash and the form's own address doesn't", async () => {
    const { access } = wilmaPages((route) => (route === "GET /!101/decisions" ? listPage().replaceAll("/new?sid", "/new/?sid") : route.startsWith("GET /!101/forms/") ? leavePage() : undefined));
    expect(JSON.parse(text(await leaveFormWith(access, { student: "Aino" }))).form).toBe("Exemption from schoolwork");
  });

  it("finds it by its Finnish name, and reads Finnish labels", async () => {
    const { data } = await form({ finnish: true }, { forms: [["40", "Hakemus iltapäivätoimintaan"], [LEAVE_ID, " Lyhytaikainen&shy; poissaolo  koulutyöstä"]] });
    expect(data.form).toBe("Lyhytaikainen poissaolo koulutyöstä");
    expect(data.asks.map((a: { label: string }) => a.label).slice(0, 3)).toEqual(["Poissaolo alkaa", "Poissaolo päättyy", "Poissaolon syy"]);
    expect(data).not.toHaveProperty("notes");
  });

  it("gives nothing of what the form shows about the child", async () => {
    const { said } = await form();
    expect(said).not.toMatch(/1\.2\.2018|Keksi|00000|Korhonen|Homeroom|page-key|A1B2|pfield/i);
    // Also when the child's details come first
    const page = leavePage().replace(/<div class="panel"><div class="panel-body"><h1>Instructions[\s\S]*?(?=<div class="panel"><div class="panel-body"><h1>Pupil)/, "");
    const { data, said: without } = await form(page);
    expect(without).not.toMatch(/1\.2\.2018|Keksi|00000|Korhonen/i);
    expect(data).not.toHaveProperty("instructions");
  });

  it("gives the first panel's words only when its heading says that they're instructions", async () => {
    const { data, said } = await form(leavePage({ heading: "Pupil’s information" }).replace("Use this form to apply for an absence.", "1.2.2018 Keksitty katu 1"));
    expect(data).not.toHaveProperty("instructions");
    expect(said).not.toMatch(/2018|Keksitty/);
    expect((await form({ finnish: true })).data.instructions).toMatch(/^Use this form/);
  });

  it.each(["Aino, use this form", "Use this for Ainon absence"])("leaves out instructions that name the child: %s", async (words) => {
    const { data } = await form(leavePage().replace("Use this form to apply", words));
    expect(data).not.toHaveProperty("instructions");
    // A word that only begins like a name isn't one
    expect((await form(leavePage().replace("Use this form to apply", "Ainoastaan etukäteen"))).data.instructions).toMatch(/^Ainoastaan/);
  });

  it.each([
    ["another name", [["43", "Loma-anomus 1-3 päivää"]]],
    ["a longer name", [["43", "Exemption from schoolwork, over 5 days"]]],
    ["a part of the name", [["43", "Schoolwork"]]],
  ] as [string, [string, string][]][])("opens no form when the leave form isn't sure (%s), and lists the names", async (_what, forms) => {
    const { result, said, requests } = await form({}, { forms: [FORMS[0], ...forms] });
    expect(result.isError).toBe(true);
    expect(said).toContain(`"${forms[0][1]}"`);
    expect(said).toMatch(/doesn't know which.*apply in Wilma/);
    expect(requests).toEqual(["GET /!101/decisions"]);
  });

  it("opens none when two have the name, as for two schools", async () => {
    const { result, said, requests } = await form({}, { forms: [[LEAVE_ID, "Exemption from schoolwork", "5"], [LEAVE_ID, "Exemption from schoolwork", "6"]] });
    expect(result.isError).toBe(true);
    expect(said).toMatch(/2 leave forms/);
    expect(requests).toEqual(["GET /!101/decisions"]);
  });

  it("says that it found no links, not that there's no form", async () => {
    const { result, said } = await form({}, { forms: [] });
    expect(result.isError).toBe(true);
    expect(said).toMatch(/No links to new applications were found/);
  });

  it.each([
    ["a field more", { extra: '<div class="form-group required"><label for="f-x">Special diet</label><input type="text" name="pfield905" id="f-x"></div>' }, /asks for date, date, text, line, line/],
    ["a tick box", { extra: '<label><input type="checkbox" name="pfield906" value="true">Agreed<input type="hidden" name="pfield906__exists" value="true"></label>' }, /checkbox/],
    ["a list to choose from", { extra: '<select name="pfield907"><option value="1">x</option></select>' }, /select/],
    ["a file", { extra: '<input type="file" name="pfield908">' }, /file/],
    ["a hidden field more", { extra: '<input type="hidden" name="pfield909__id" value="0">' }, /1 hidden field/],
    ["a saved application", { editid: "777" }, /isn't a new application/],
    ["another form's number", { formid: "42" }, /another form/],
    ["no school", { sid: "" }, /keys/],
    ["another school than its link", { sid: "6" }, /keys/],
    ["no check code", { checkcode: "" }, /keys/],
    ["fields that may stay empty", { optional: true }, /required/],
    ["no save button", { buttons: '<input type="submit" name="cancelbtn" value="Cancel">' }, /save button/],
    ["unknown labels", { labels: ["Alku", "Loppu"] as [string, string] }, /first day.*last day/],
    ["another question than the reason", { reasonLabel: "Special diet" }, /for the reason/],
    ["another last field", { guardianLabel: "Address", guardian: "Keksitty katu 1" }, /guardian's name/],
    ["a guardian's other detail", { guardianLabel: "Guardian's address" }, /guardian's name/],
    ["the days the other way round", { labels: ["Last day of absence", "First day of absence"] as [string, string] }, /first day.*last day/],
  ])("tells when the form isn't the one it knows: %s", async (_what, page, expected) => {
    const { data } = await form(page);
    expect(data.notes.join(" ")).toMatch(/isn't built as this server knows it/);
    expect(data.notes.join(" ")).toMatch(expected);
    // An unknown text field may hold something else than the guardian's name
    expect(data).not.toHaveProperty("guardian");
  });

  it("gives a field's label without what's filled in or offered inside it", async () => {
    const { data, said } = await form({ extra: '<label>Address <textarea name="pfield905">Keksitty katu 1</textarea></label><label>Teacher <select name="pfield906"><option selected>Korhonen Sari</option></select></label>' });
    expect(data.asks.slice(4).map((a: { label: string }) => a.label)).toEqual(["Address", "Teacher"]);
    expect(said).not.toMatch(/Keksitty|Korhonen/);
  });

  it("sees a field that HTML itself marks as required", async () => {
    const { data } = await form(leavePage({ optional: true }).replace(/<(input|textarea)(?= (class="form-control|name="pfield903))/g, "<$1 required"));
    expect(data.asks.map((a: { required: boolean }) => a.required)).toEqual([true, true, true, true]);
    expect(data).not.toHaveProperty("notes");
  });

  it("says when the guardian's name isn't filled in", async () => {
    const { data } = await form({ guardian: "" });
    expect(data).not.toHaveProperty("guardian");
    expect(data).not.toHaveProperty("notes");
  });

  it.each([
    ["another child's form", leavePage({ actionChild: "102" })],
    ["no form", "<html><body><main><h1>Huolto</h1></main></body></html>"],
    ["two forms", leavePage() + leavePage()],
  ])("doesn't take %s for the leave form", async (_what, page) => {
    const { result, said } = await form(page);
    expect(result.isError).toBe(true);
    expect(said).toMatch(/didn't show the leave form/);
  });
});
