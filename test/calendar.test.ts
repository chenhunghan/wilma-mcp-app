import { finnishTime } from "@wilm-ai/wilma-client/core";
import { describe, expect, it, vi } from "vitest";
import {
  CALENDAR_MAX_DAYS,
  calendarRange,
  calendarWith,
  examEvents,
  invitationEvents,
  parseWilmaMinute,
  unusualDays,
} from "../src/calendar.js";

/** A school day's lessons: first start and last end are what count. */
function day(date: string, start: string, end: string, subject = "Matematiikka", subjectCode = "MA") {
  return [
    { date, dayOfWeek: 0, start, end: start, subject, subjectCode, teacher: "", teacherCode: "", groupId: 1 },
    { date, dayOfWeek: 0, start: end, end, subject: "Äidinkieli", subjectCode: "AI", teacher: "", teacherCode: "", groupId: 2 },
  ];
}

/** Mon-Fri of the week starting `monday`, 08:15-14:00 (Fridays 08:15-12:00). */
function week(monday: string, except: Record<string, [string, string] | null> = {}) {
  const out = [];
  for (let i = 0; i < 5; i++) {
    const date = new Date(`${monday}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + i);
    const iso = date.toISOString().slice(0, 10);
    if (iso in except) {
      const times = except[iso];
      if (times) out.push(...day(iso, ...times));
      continue;
    }
    out.push(...day(iso, "08:15", i === 4 ? "12:00" : "14:00"));
  }
  return out;
}

describe("the calendar's range", () => {
  it("is four weeks from today by default", () => {
    expect(calendarRange({}, "2027-01-11")).toEqual({ from: "2027-01-11", to: "2027-02-07" });
  });

  it("is capped, and a range that ends before it starts is refused", () => {
    expect(calendarRange({ from: "2027-01-01", to: "2027-06-01" }, "2027-01-11")).toEqual({
      from: "2027-01-01",
      to: "2027-01-31",
    });
    expect(CALENDAR_MAX_DAYS).toBe(31);
    expect(() => calendarRange({ from: "2027-01-10", to: "2027-01-01" }, "2027-01-11")).toThrow(/before it starts/);
    expect(() => calendarRange({ from: "2027-02-30" }, "2027-01-11")).toThrow();
  });
});

describe("unusual school days (as WilmAI Home finds them)", () => {
  const lessons = [
    ...week("2027-01-04"),
    ...week("2027-01-11", { "2027-01-13": null, "2027-01-14": ["10:15", "14:00"], "2027-01-15": ["08:15", "12:20"] }),
    ...week("2027-01-18"),
  ];
  const days = ["2027-01-11", "2027-01-12", "2027-01-13", "2027-01-14", "2027-01-15", "2027-01-16", "2027-01-17"];

  it("finds a weekday without lessons and a start 30 minutes or more off that weekday's usual", () => {
    expect(unusualDays(lessons, days)).toEqual([
      { date: "2027-01-13", kind: "no-lessons" },
      { date: "2027-01-14", kind: "hours", start: "10:15", usualStart: "08:15" },
    ]);
  });

  it("knows each weekday's own usual time: a short Friday isn't unusual", () => {
    expect(unusualDays(lessons, ["2027-01-08"])).toEqual([]);
  });

  it("says nothing about a week it knows no lessons for (not published yet, or a holiday)", () => {
    expect(unusualDays(lessons, ["2027-01-25", "2027-01-26"])).toEqual([]);
  });

  it("reports an end time off the usual too", () => {
    const late = [...week("2027-01-04"), ...week("2027-01-11", { "2027-01-12": ["08:15", "15:30"] })];
    expect(unusualDays(late, ["2027-01-12"])).toEqual([{ date: "2027-01-12", kind: "hours", end: "15:30", usualEnd: "14:00" }]);
  });
});

describe("exams", () => {
  const exam = (date: string, extra: Record<string, unknown> = {}) => ({
    examId: 7,
    date,
    name: "Koe 3",
    subject: "Matematiikka",
    subjectCode: "MA",
    topic: "Murtoluvut s. 40-52",
    teacher: "Korhonen Sari",
    teacherCode: "KOR",
    ...extra,
  });
  const range = { from: "2027-01-11", to: "2027-02-07" };

  it("takes the exam's own start time, else its lesson's", () => {
    const lessons = day("2027-01-14", "09:00", "13:00");
    expect(examEvents([exam("2027-01-14", { time: "08:30" })], lessons, range)).toEqual([
      { date: "2027-01-14", kind: "exam", time: "08:30", title: "Matematiikka: Koe 3", topic: "Murtoluvut s. 40-52" },
    ]);
    expect(examEvents([exam("2027-01-14")], lessons, range)[0]).toMatchObject({ time: "09:00", end: "09:00" });
  });

  it("finds the lesson of an exam whose course code differs only after the underscore", () => {
    const lessons = day("2027-01-14", "10:15", "13:00").map((l) => ({ ...l, subject: "Matikka", subjectCode: "MA_" }));
    const coded = exam("2027-01-14", { subjectCode: "MA_91" });
    expect(examEvents([coded], lessons, range)[0]).toMatchObject({ time: "10:15" });
  });

  it("prefers the lesson with the exam's own code over another course of the same subject", () => {
    const lesson = (start: string, subjectCode: string) =>
      ({ date: "2027-01-14", dayOfWeek: 3, start, end: start.replace(/:\d\d$/, ":45"), subject: "Matematiikka", subjectCode, teacher: "", teacherCode: "", groupId: 1 });
    const lessons = [lesson("08:15", "MA2_91"), lesson("11:00", "MA3_91")];
    expect(examEvents([exam("2027-01-14", { subjectCode: "MA3_91" })], lessons, range)[0]).toMatchObject({ time: "11:00" });
  });

  it("leaves out exams outside the range", () => {
    expect(examEvents([exam("2027-03-01")], [], range)).toEqual([]);
  });
});

describe("invitations", () => {
  const listing = (id: number, status: string | null, extra: string | null, unread = false, subject = "Vanhempainvartit") => ({
    message: { wilmaId: id, subject, unread, sentAt: finnishTime(2027, 1, 5, 12, 0) },
    status,
    extra,
  });
  const range = { from: "2027-01-11", to: "2027-02-07" };

  it("reads Wilma's minute format", () => {
    expect(parseWilmaMinute("29.01.2027 13:00")).toEqual({ date: "2027-01-29", time: "13:00" });
    expect(parseWilmaMinute("1.2.2027")).toEqual({ date: "2027-02-01" });
    expect(parseWilmaMinute("ma 1.2.")).toBeNull();
  });

  it("gives a time without its year the year it falls in after the invitation was sent", () => {
    expect(parseWilmaMinute("14.10. klo 18:00", finnishTime(2026, 10, 1, 12, 0))).toEqual({ date: "2026-10-14", time: "18:00" });
    expect(parseWilmaMinute("12.1. klo 17:00", finnishTime(2026, 12, 10, 12, 0))).toEqual({ date: "2027-01-12", time: "17:00" });
    expect(parseWilmaMinute("14.10. klo 18:00")).toBeNull();
  });

  it("puts the time the family signed up for on the calendar, from the list alone", () => {
    const events = invitationEvents([listing(1, "Applied", "20.01.2027 17:30")], new Map(), range, finnishTime(2027, 1, 10, 12, 0));
    expect(events).toEqual([{ date: "2027-01-20", kind: "invitation", time: "17:30", title: "Vanhempainvartit", messageId: 1 }]);
  });

  it("gives an open invitation's sign-up deadline, from an invitation that was opened", () => {
    const slot = (id: string, hour: number, extra: Record<string, unknown> = {}) => ({
      id,
      start: finnishTime(2027, 1, 27, hour, 0),
      end: finnishTime(2027, 1, 27, hour, 15),
      enrollStart: finnishTime(2027, 1, 1, 8, 0),
      enrollEnd: finnishTime(2027, 1, 22, 23, 59),
      cancelUntil: null,
      info: "",
      subject: "",
      maxPeople: 1,
      peopleCount: 0,
      selected: false,
      selectedByOther: null,
      wilmaState: "available",
      canDecline: true,
      declined: false,
      ...extra,
    });
    const opened = new Map([[2, { mustApply: true, canDecline: true, declined: false, slots: [slot("a", 14), slot("b", 15)] }]]);
    const events = invitationEvents([listing(2, null, null)], opened, range, finnishTime(2027, 1, 10, 12, 0));
    expect(events).toEqual([{ date: "2027-01-22", kind: "sign-up-ends", time: "23:59", title: "Vanhempainvartit", messageId: 2 }]);

    const chosen = new Map([[2, { ...opened.get(2)!, slots: [slot("a", 14, { selectedByOther: "Matti Virtanen" }), slot("b", 15)] }]]);
    expect(invitationEvents([listing(2, null, null)], chosen, range, finnishTime(2027, 1, 10, 12, 0))).toEqual([
      { date: "2027-01-27", kind: "invitation", time: "14:00", end: "14:15", title: "Vanhempainvartit", messageId: 2 },
    ]);
  });

  it("leaves out closed sign-ups and times outside the range", () => {
    const now = finnishTime(2027, 1, 10, 12, 0);
    expect(invitationEvents([listing(3, "ExpiredReg", "05.01.2027 14:00"), listing(4, "Applied", "01.03.2027 10:00")], new Map(), range, now)).toEqual([]);
  });
});

describe("the calendar tool", () => {
  function setup(listings: ReturnType<typeof listingOf>[]) {
    const client = {
      schedule: { list: vi.fn(async () => [...week("2027-01-04"), ...week("2027-01-11", { "2027-01-13": null })]) },
      exams: { upcoming: vi.fn(async () => []) },
      invitations: { list: vi.fn(async () => listings) },
      messages: {
        get: vi.fn(async () => ({ invitation: { mustApply: true, canDecline: false, declined: false, slots: [] } })),
      },
    };
    const access = {
      selectStudents: vi.fn(async () => [{ studentNumber: "123", name: "Aino Virtanen", account: 0 }]),
      client: vi.fn(async () => client),
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { access: access as any, client };
  }
  function listingOf(id: number, status: string | null, unread: boolean, sentDay = 5) {
    return { message: { wilmaId: id, subject: `Kutsu ${id}`, unread, sentAt: finnishTime(2027, 1, sentDay, 12, 0) }, status, extra: null };
  }
  const now = () => finnishTime(2027, 1, 11, 9, 0);
  const text = (r: { content: unknown }) => (r.content as { text: string }[])[0].text;

  it("reads the timetable once, with two weeks before the range for the usual times", async () => {
    const { access, client } = setup([]);
    const data = JSON.parse(text(await calendarWith(access, { from: "2027-01-11", to: "2027-01-15" }, now)));
    expect(client.schedule.list).toHaveBeenCalledOnce();
    expect(client.schedule.list).toHaveBeenCalledWith({ from: "2026-12-28", to: "2027-01-15" });
    expect(data).toEqual({
      from: "2027-01-11",
      to: "2027-01-15",
      students: [{ student: { studentNumber: "123", name: "Aino Virtanen" }, events: [{ date: "2027-01-13", kind: "no-lessons" }] }],
    });
  });

  it("says that days that have passed come without their exams", async () => {
    const { access } = setup([]);
    const passed = JSON.parse(text(await calendarWith(access, { from: "2027-01-08", to: "2027-01-15" }, now)));
    expect(passed.note).toMatch(/Exams are listed from today \(2027-01-11\) on\. wilma_grades/);
    expect(JSON.parse(text(await calendarWith(access, {}, now)))).not.toHaveProperty("note");
  });

  it("never opens an unread invitation (that would mark it read), and opens at most three read ones", async () => {
    const { access, client } = setup([
      listingOf(1, null, true),
      listingOf(2, null, false),
      listingOf(3, null, false),
      listingOf(4, null, false),
      listingOf(5, null, false),
      listingOf(6, "Applied", false),
    ]);
    const data = JSON.parse(text(await calendarWith(access, {}, now)));
    expect(client.messages.get.mock.calls.map((c) => (c as unknown[])[0])).toEqual([2, 3, 4]);
    expect(data.students[0].unopenedInvitations).toEqual([
      { messageId: 1, subject: "Kutsu 1" },
      { messageId: 5, subject: "Kutsu 5" },
      // A sign-up without a time the list gives can't be placed: named rather than left out.
      { messageId: 6, subject: "Kutsu 6" },
    ]);
  });

  it("names an opened invitation Wilma gave no slots for, instead of leaving it out", async () => {
    const { access, client } = setup([listingOf(2, null, false)]);
    client.messages.get.mockResolvedValueOnce({} as never);
    const data = JSON.parse(text(await calendarWith(access, {}, now)));
    expect(data.students[0].unopenedInvitations).toEqual([{ messageId: 2, subject: "Kutsu 2" }]);
  });

  it("knows a Monday without lessons at the end of the range, from the rest of its week", async () => {
    const { access, client } = setup([]);
    const timetable = [...week("2027-01-04"), ...week("2027-01-11"), ...week("2027-01-18", { "2027-01-18": null })];
    // As the client does: only lessons within the dates asked for.
    client.schedule.list.mockImplementationOnce((async ({ from, to }: { from: string; to: string }) =>
      timetable.filter((l) => l.date >= from && l.date <= to)) as never);
    const data = JSON.parse(text(await calendarWith(access, { from: "2027-01-11", to: "2027-01-18" }, now)));
    expect(data.students[0].events).toEqual([{ date: "2027-01-18", kind: "no-lessons" }]);
  });

  it("doesn't open old invitations, but still names them", async () => {
    const { access, client } = setup([listingOf(1, null, false, -200)]);
    const data = JSON.parse(text(await calendarWith(access, {}, now)));
    expect(client.messages.get).not.toHaveBeenCalled();
    expect(data.students[0].unopenedInvitations).toEqual([{ messageId: 1, subject: "Kutsu 1" }]);
  });

  it("names at most ten invitations it didn't open", async () => {
    const { access } = setup(Array.from({ length: 13 }, (_, i) => listingOf(i + 1, null, true)));
    const data = JSON.parse(text(await calendarWith(access, {}, now)));
    expect(data.students[0].unopenedInvitations).toHaveLength(10);
    expect(data.students[0].moreUnopenedInvitations).toBe(3);
  });
});
