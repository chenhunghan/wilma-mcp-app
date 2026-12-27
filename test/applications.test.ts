import { describe, expect, it } from "vitest";
import { applicationsWith } from "../src/applications.js";
import { FINNISH_HEAD, FORMS, HEAD, NO_DECISION, ROWS, listPage, table, type ListPage } from "./support/application-pages.js";
import { wilmaPages, type Answer } from "./support/wilma-pages.js";

const text = (r: { content: unknown }) => (r.content as { text: string }[])[0].text;

async function list(page: ListPage | Answer = {}) {
  const answer = typeof page === "string" || page instanceof Error || "status" in page || "location" in page ? (page as Answer) : listPage(page as ListPage);
  const { access, requests } = wilmaPages((route) => (route === "GET /!101/decisions" ? answer : undefined));
  const result = await applicationsWith(access, { student: "Aino" });
  const said = text(result);
  return { result, said, requests, data: said.startsWith("{") ? JSON.parse(said) : null };
}

describe("applications and decisions", () => {
  it("gives each row under Wilma's columns, and the forms that can be filled in", async () => {
    const { data, requests } = await list();
    expect(data).toEqual({
      student: { studentNumber: "101", name: "Virtanen Aino" },
      applications: [
        { school: "Kalevan koulu", form: "A1 Exemption from schoolwork", applied: "2026-12-20", waiting: true },
        { school: "Kalevan koulu", form: "A1 Exemption from schoolwork", applied: "2026-09-03", decision: "Exemption granted", decided: "2026-09-04", valid: "2026-09-14 – 2026-09-15" },
        { school: "Kalevan koulu", decision: "Finnish as a second language", decided: "2025-08-10", valid: "2025-08-11 –" },
      ],
      newForms: FORMS.map(([, name]) => name),
    });
    expect(requests).toEqual(["GET /!101/decisions"]);
  });

  it.each([
    ["only a space", " &nbsp;", "", true],
    ["Wilma's link without words", NO_DECISION, "", true],
    ["a link without words that has a title", '<a href="/!101/decisions/students/7001/view/9003" title="Myönnetty"></a>', "", false],
    ["a link that looks like an icon", '<a href="/!101/decisions/students/7001/view/9003" class="icon-ok"></a>', "", false],
    ["a picture in a link", '<a href="/!101/decisions/students/7001/view/9003"><img src="/ok.png" alt="Myönnetty"></a>', "", false],
    ["Wilma's link and the day of a decision", NO_DECISION, "4.9.2026", false],
    ["a picture", '<img src="/ok.png" alt="Myönnetty">', "", false],
    ["an icon", '<span class="vismaicon vismaicon-ok" title="Myönnetty"></span>', "", false],
    ["an icon without words", '<i class="icon-ok"></i>', "", false],
    ["nothing, but a day of the decision", "", "4.9.2026", false],
  ])("says that an application waits only when its decision is really empty: %s", async (_what, decision, decided, waiting) => {
    const { data } = await list({ body: table([["Kalevan koulu", "Vapaa", "3.9.2026", decision, decided, ""]]) });
    expect(data.applications[0].waiting).toBe(waiting || undefined);
  });

  it.each([
    ["the day under a heading that isn't known", ["Application", "Decision", "Decision date", "Date of decision"], ["Vapaa", "", "", "4.9.2026"]],
    ["the day under a repeated heading", ["Application", "Decision", "Decision date", "Decision date"], ["Vapaa", "", "", "4.9.2026"]],
    ["the decision under a repeated heading", ["Application", "Decision", "Decision", "Decision date"], ["Vapaa", "", "Myönnetty", ""]],
    ["no column for the day", ["Application", "Decision"], ["Vapaa", ""]],
  ])("doesn't say so of a row in a list built in another way: %s", async (_what, head, cells) => {
    const { data } = await list({ body: table([cells], head) });
    expect(data.applications).toHaveLength(1);
    expect(data.applications[0]).not.toHaveProperty("waiting");
  });

  it("doesn't say so on a page that ended in the middle", async () => {
    const { said } = await list(listPage().replace("</html>", ""));
    expect(said).toContain('"applied":"2026-12-20"');
    expect(said).not.toContain("waiting");
  });

  it("reads the Finnish page's columns", async () => {
    const [english, finnish] = await Promise.all([HEAD, FINNISH_HEAD].map((head) => list({ body: table(ROWS, head) })));
    expect(finnish.data).toEqual(english.data);
  });

  it("knows the other name for the day of the decision", async () => {
    const { data } = await list({ body: table(ROWS, FINNISH_HEAD.map((h) => (h === "Päätöksen pvm" ? "Päätöksen päivämäärä" : h))) });
    expect(data.applications[1].decided).toBe("2026-09-04");
  });

  it("gives a date in a column that it doesn't know as the others, but no date inside words", async () => {
    const cells = ["Vapaa", "Kyllä 4.9.2026", "14.9.2026", "14.9.2026 – 15.9.2026", "11.8.2025 -", "Kokous 1.9.2026", "31.2.2027", "–"];
    const { data } = await list({ body: table([cells], ["Hakemus", "Päätös", "Käsitelty", "Aika", "Alkaen", "Huom", "Muu", "Tyhjä"]) });
    expect(data.applications).toEqual([
      { form: "Vapaa", decision: "Kyllä 4.9.2026", Käsitelty: "2026-09-14", Aika: "2026-09-14 – 2026-09-15", Alkaen: "2025-08-11 -", Huom: "Kokous 1.9.2026", Muu: "31.2.2027", Tyhjä: "–" },
    ]);
  });

  it("keeps a column that it doesn't know under Wilma's own heading, and a day that doesn't exist as it is", async () => {
    const { data } = await list({ body: table([["Vapaa", "Laine", "Hylätty", "31.2.2027", "Avaa"]], ["Hakemus", "Käsittelijä", "Päätös", "Päätöksen päivämäärä", ""]) });
    expect(data.applications).toEqual([{ form: "Vapaa", Käsittelijä: "Laine", decision: "Hylätty", decided: "31.2.2027", "column 5": "Avaa" }]);
  });

  it("keeps two columns with the same heading apart, and a cell's parts", async () => {
    const { data } = await list({ body: table([["Vapaa", "<div>Kyllä</div><div>Laine</div>", "a", "b"]], ["Application", "Decision", "Info", "Info"]) });
    expect(data.applications).toEqual([{ form: "Vapaa", decision: "Kyllä Laine", Info: "a", "Info 2": "b" }]);
  });

  it("takes a heading for a word, also one that JavaScript's objects have", async () => {
    const { data } = await list({ body: table([["Trip", "Yes", "a"]], ["Application", "Decision", "constructor"]) });
    expect(data.applications).toEqual([{ form: "Trip", decision: "Yes", constructor: "a" }]);
  });

  it("keeps every cell when a heading reads like the name for a repeated one", async () => {
    const { data } = await list({ body: table([["Trip", "Yes", "a", "b", "c"]], ["Application", "Decision", "Info", "Info", "Info 2"]) });
    expect(Object.values(data.applications[0])).toEqual(["Trip", "Yes", "a", "b", "c"]);
  });

  it("says that there are none only with Wilma's own sign: a list without rows, or its words", async () => {
    const rowless = await list({ body: table([]) });
    expect(rowless.data).toMatchObject({ applications: [], notes: ["Wilma's list has no rows."] });
    const empty = await list({ body: "<h2>Miksi tämä sivu on tyhjä?</h2><p>Opiskelijalla ei ole hakemuksia tai päätöksiä.</p>" });
    expect(empty.data).toMatchObject({ applications: [], notes: ['Wilma says: "Opiskelijalla ei ole hakemuksia tai päätöksiä."'] });
    for (const { data } of [rowless, empty]) expect(data).not.toHaveProperty("page");
    // Other words, also the same page in English, aren't a known sign
    for (const body of ["", "<h2>Why is this page empty?</h2><p>x</p>", "<p>Opiskelijalla ei ole hakemuksia tai päätöksiä. Katso arkisto.</p>"]) {
      const { data } = await list({ body });
      expect(data).not.toHaveProperty("applications");
      expect(data.notes.join(" ")).toMatch(/list wasn't understood.*may have applications/);
      expect(data.page.outline).toMatch(/^main/);
    }
  });

  it("doesn't call a list empty whose only row it couldn't read", async () => {
    const { data } = await list({ body: table([]).replace("<tbody>", '<tbody><tr><td colspan="6">Jotain</td></tr>') });
    expect(data).not.toHaveProperty("applications");
    expect(data.notes.join(" ")).toMatch(/1 row wasn't understood/);
    expect(data.page.outline).toContain("table.datatable.table.index-table.allow-printlink");
  });

  it("counts a row that it doesn't understand instead of dropping it, without its words", async () => {
    const body = table(ROWS).replace("</tbody>", '<tr><td colspan="6">Salainen huomautus</td></tr><tr><td>Vain yksi</td></tr></tbody>');
    const { data, said } = await list({ body });
    expect(data.applications).toHaveLength(3);
    expect(data.notes.join(" ")).toMatch(/2 rows weren't understood/);
    expect(said).not.toMatch(/Salainen|Vain yksi/);
  });

  it.each([
    ["a cell over two columns", `<tr><td colspan="2">Salainen</td>${"<td>x</td>".repeat(5)}</tr>`],
    ["a cell too few", `<tr>${"<td>Salainen</td>".repeat(5)}</tr>`],
    ["neither an application nor a decision", `<tr><td>Salainen</td>${"<td></td>".repeat(5)}</tr>`],
  ])("doesn't put a row's cells under the wrong headings: %s", async (_what, row) => {
    const { data, said } = await list({ body: table(ROWS).replace("</tbody>", `${row}</tbody>`) });
    expect(data.applications).toHaveLength(3);
    expect(data.notes.join(" ")).toMatch(/1 row wasn't understood/);
    expect(said).not.toMatch(/Salainen/);
  });

  it("counts a row above the headings, and takes no headings over two columns", async () => {
    const above = await list({ body: table(ROWS).replace("<thead>", "<thead><tr><td>Salainen</td></tr>") });
    expect(above.data.applications).toHaveLength(3);
    expect(above.data.notes.join(" ")).toMatch(/1 row wasn't understood/);
    const wide = await list({ body: table(ROWS).replace("<th>School", '<th colspan="2">School') });
    expect(wide.data).not.toHaveProperty("applications");
  });

  it("believes the rows, not the words for an empty page beside them", async () => {
    const words = "<p>Opiskelijalla ei ole hakemuksia tai päätöksiä.</p>";
    const one = await list({ body: table(ROWS) + words });
    expect(one.data.applications).toHaveLength(3);
    expect(one.data).not.toHaveProperty("notes");
    const two = await list({ body: table(ROWS) + table(ROWS) + words });
    expect(two.data.notes.join(" ")).toMatch(/list wasn't understood/);
  });

  it("takes two lists on a page for one that it doesn't know: a row may be in both", async () => {
    const { data } = await list({ body: table(ROWS) + table([ROWS[0]]) });
    expect(data).not.toHaveProperty("applications");
    expect(data.notes.join(" ")).toMatch(/list wasn't understood/);
  });

  it("says that a page ended in the middle", async () => {
    const { data } = await list(listPage().replace(/<\/tbody>[\s\S]*$/, ""));
    expect(data.applications).toHaveLength(3);
    expect(data.notes.join(" ")).toMatch(/ended in the middle/);
  });

  describe("a page that it doesn't understand", () => {
    // As a list of cards, with a table for something else
    const cards = `<h2>Virtanen Aino</h2><div class="card item-123456"><h3>Salainen hakemus</h3><p class="when">Hylätty 3.9.2026</p></div><div class="card item-234567"><h3>Toinen</h3><p class="when">x</p></div>
<table class="info"><tr><th>Osoite</th><th>Puhelin</th><td>Keksitty katu 1</td></tr></table>`;

    it("says so, and never that there are none", async () => {
      const { data } = await list({ body: cards });
      expect(data).not.toHaveProperty("applications");
      expect(data.notes.join(" ")).toMatch(/list wasn't understood.*may have applications/);
      expect(data.newForms).toHaveLength(3);
    });

    it("tells how the page is built, and none of its words", async () => {
      const { data, said } = await list({ body: cards });
      expect(data.page.outline).toContain("div.card.item-#{h3 p.when} ×2");
      expect(data.page.title).toBe("Applications and Decisions");
      expect(said).not.toMatch(/Salainen|Hylätty|Keksitty|Osoite|Puhelin|Cookie|Toinen|\d{4,}|9001/);
    });

    it("leaves names and numbers out of the headings that it gives", async () => {
      const body = '<h1>Hakemukset: Virtanen Aino, 0401234567</h1><table><thead><tr><th>Päivä</th><th>Eetu 2020</th></tr></thead><tbody><tr><td>Salaisuus</td><td>x</td></tr></tbody></table>';
      const { data, said } = await list(listPage({ body }).replace(/<h1 class="sr-only">.*?<\/h1>/, ""));
      expect(data.page).toMatchObject({ title: "Hakemukset: … …, #", columns: ["Päivä", "… #"] });
      expect(said).not.toMatch(/Salaisuus|0401234567|Eetu/);
    });

    it("shortens a long outline, and says so", async () => {
      const body = Array.from({ length: 400 }, (_, i) => `<div class="kind-${String.fromCharCode(97 + (i % 26))}${i % 7}x"><p></p></div>`).join("");
      const { data } = await list({ body });
      expect(data.page.outline.length).toBeLessThan(1700);
      expect(data.page.outline).toMatch(/cut here$/);
    });
  });

  it("doesn't call a list empty when the page ended before its rows", async () => {
    const { data, said } = await list(listPage().replace(/<tbody>[\s\S]*/, ""));
    expect(data).not.toHaveProperty("applications");
    expect(said).not.toMatch(/no rows/);
    expect(data.notes.join(" ")).toMatch(/ended in the middle/);
  });

  it("doesn't say that Wilma offers no forms when it found no links", async () => {
    const { data } = await list({ forms: [] });
    expect(data).not.toHaveProperty("newForms");
    expect(data.notes.join(" ")).toMatch(/No links to new applications were found/);
  });

  it("takes only links to this child's new forms", async () => {
    const extra = `<a href="/!102/forms/50/new?sid=5">Sisaruksen</a><a href="https://other.example/!101/forms/51/new">Muualla</a><a href="/!101/forms/52/9001">Vanha</a><a href="/!101/forms/53/newer">x</a><a href="/!101/forms/40/new?sid=5">Application for after-school activities</a>`;
    const { data } = await list({ above: extra });
    expect(data.newForms).toEqual(FORMS.map(([, name]) => name));
  });

  it.each([403, 404])("says that this Wilma doesn't show the page (HTTP %i), not that there are none", async (status) => {
    const { result, said } = await list({ status });
    expect(result.isError).toBe(true);
    expect(said).toMatch(/doesn't show "Applications and decisions"/);
  });

  it("says that Wilma showed another page", async () => {
    const { access } = wilmaPages((route) => (route === "GET /!101/decisions" ? { status: 302, location: "/!101/" } : listPage()));
    const result = await applicationsWith(access, { student: "Aino" });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/showed another page/);
  });

  it("lets an outage through to the tool's error answer", async () => {
    await expect(list({ status: 500 })).rejects.toThrow(/500/);
  });

  it("reads HEAD's columns whatever their case and spaces", async () => {
    const { data } = await list({ body: table(ROWS, HEAD.map((h) => ` <span>${h.toUpperCase()}</span>\n `)) });
    expect(data.applications[1]).toMatchObject({ applied: "2026-09-03", decision: "Exemption granted" });
  });
});
