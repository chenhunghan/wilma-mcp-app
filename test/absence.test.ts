import { SessionEndedError } from "@wilm-ai/wilma-client/core";
import { NotOfferedError, WriteRefusedError, WriteUnconfirmedError } from "@wilm-ai/wilma-client/write";
import { describe, expect, it, vi } from "vitest";
import { absenceFormWith, reportAbsenceWith, type AbsenceWrites } from "../src/absence.js";

function form(extra: Record<string, unknown> = {}) {
  return {
    kind: "absence-report" as const,
    date: "2027-01-12",
    dateLabel: "Tänään, 12.1.",
    reasons: [{ value: "83", label: "Terveydellinen syy" }],
    acceptsText: true,
    guidance: "Ilmoitus näkyy opettajille Wilmassa.",
    form: { action: "/!123/attendance/savereport", fields: [], selects: [], textareas: [], buttons: [], checkboxes: [] },
    reasonField: "type",
    textField: "text",
    noticesBefore: [],
    ...extra,
  };
}

function setup(prepared: ReturnType<typeof form> | Error = form()) {
  const client = {};
  const access = {
    selectStudents: vi.fn(async () => [{ studentNumber: "123", name: "Aino Virtanen", account: 0 }]),
    client: vi.fn(async () => client),
  };
  const writes = {
    prepare: vi.fn(async () => {
      if (prepared instanceof Error) throw prepared;
      return prepared;
    }),
    send: vi.fn(async () => ({ notice: "Poissaoloilmoitus tallennettu." })),
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { access: access as any, writes: writes as unknown as AbsenceWrites & { send: ReturnType<typeof vi.fn> } };
}

const text = (r: { content: unknown }) => (r.content as { text: string }[])[0].text;
const report = { student: "Aino", date: "2027-01-12", reason: "83", text: "Kuumetta" };

describe("absence form", () => {
  it("shows the day Wilma reports and the school's reasons, without the form's internals", async () => {
    const { access, writes } = setup();
    const data = JSON.parse(text(await absenceFormWith(access, { student: "Aino" }, writes)));
    expect(data).toEqual({
      student: { studentNumber: "123", name: "Aino Virtanen" },
      date: "2027-01-12",
      dateLabel: "Tänään, 12.1.",
      reasons: [{ value: "83", label: "Terveydellinen syy" }],
      acceptsText: true,
      guidance: "Ilmoitus näkyy opettajille Wilmassa.",
    });
  });

  it("says plainly when Wilma doesn't offer a report", async () => {
    const { access, writes } = setup(new NotOfferedError("Wilma doesn't offer an absence report for this child right now."));
    const result = await absenceFormWith(access, { student: "Aino" }, writes);
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/doesn't offer an absence report/);
  });
});

describe("reporting an absence", () => {
  it("reports the day and reason the user agreed to, once", async () => {
    const { access, writes } = setup();
    const result = await reportAbsenceWith(access, report, writes);
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(text(result))).toMatchObject({
      done: true,
      date: "2027-01-12",
      reason: "Terveydellinen syy",
      notice: "Poissaoloilmoitus tallennettu.",
    });
    expect(writes.send).toHaveBeenCalledOnce();
    expect(writes.send.mock.calls[0][2]).toEqual({ reason: "83", text: "Kuumetta" });
  });

  it("takes the reason by its label too", async () => {
    const { access, writes } = setup();
    await reportAbsenceWith(access, { ...report, reason: "terveydellinen syy" }, writes);
    expect(writes.send.mock.calls[0][2]).toMatchObject({ reason: "83" });
  });

  it("refuses a day other than the one Wilma's form reports, without sending", async () => {
    // After 12:00 Wilma's form moves to the next day: the user agreed to today
    const { access, writes } = setup(form({ date: "2027-01-13", dateLabel: "Huomenna, 13.1." }));
    const result = await reportAbsenceWith(access, report, writes);
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/2027-01-13.*not 2027-01-12.*Nothing was sent/);
    expect(writes.send).not.toHaveBeenCalled();
  });

  it("refuses when Wilma's form doesn't say which day", async () => {
    const { access, writes } = setup(form({ date: null }));
    const result = await reportAbsenceWith(access, report, writes);
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/Nothing was sent/);
    expect(writes.send).not.toHaveBeenCalled();
  });

  it("refuses a reason the school doesn't offer", async () => {
    const { access, writes } = setup();
    const result = await reportAbsenceWith(access, { ...report, reason: "Loma" }, writes);
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/Terveydellinen syy.*Nothing was sent/);
    expect(writes.send).not.toHaveBeenCalled();
  });

  it("refuses details the form has no field for, so they aren't dropped silently", async () => {
    const { access, writes } = setup(form({ acceptsText: false, textField: null }));
    const result = await reportAbsenceWith(access, report, writes);
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/no field for details.*Nothing was sent/);
    expect(writes.send).not.toHaveBeenCalled();
    const without = await reportAbsenceWith(access, { student: "Aino", date: "2027-01-12", reason: "83" }, writes);
    expect(without.isError).toBeFalsy();
  });

  it.each([
    [new NotOfferedError("Wilma doesn't offer an absence report for this child right now."), /Nothing was sent/],
    [new WriteRefusedError("Wilma didn't take the report: Virhe"), /refused it.*Nothing changed/],
    [new WriteUnconfirmedError("Wilma didn't confirm the report."), /don't send it again.*lesson notes/],
    [new SessionEndedError("Wilma ended the session; nothing was sent. Prepare it again."), /ended the session.*Nothing was sent/],
    // After the form was posted: the confirming read failed, so it may have gone through.
    [new SessionEndedError(), /may have gone through: don't send it again.*lesson notes/],
    [new TypeError("fetch failed"), /fetch failed.*may have gone through: don't send it again/],
  ])("says whether anything reached Wilma: %s", async (err, expected) => {
    const { access, writes } = setup();
    writes.send.mockRejectedValueOnce(err);
    const result = await reportAbsenceWith(access, report, writes);
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(expected);
    expect(writes.send).toHaveBeenCalledOnce();
  });

  it("lets errors before sending through to the tool's error answer", async () => {
    const { access, writes } = setup();
    vi.mocked(writes.prepare).mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(reportAbsenceWith(access, report, writes)).rejects.toThrow("fetch failed");
    expect(writes.send).not.toHaveBeenCalled();
  });
});
