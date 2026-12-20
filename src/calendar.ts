/**
 * The dates a family keeps in its calendar, from Wilma's own data only:
 * exams, school days without lessons or with a start or finish off the usual,
 * the time signed up for in an invitation, and an open invitation's sign-up
 * deadline. Trips, events and holidays the school announces in bulletins and
 * messages aren't here: the assistant reads those itself.
 *
 * Modelled on WilmAI Home's family calendar ("1. Wilma's own data" in
 * apps/home/src/data/calendar.ts) and its unusualDays
 * (apps/home/src/data/schedule.ts), MIT, Copyright (c) 2026 Wilm.ai.
 *
 * Wilma requests per child: one timetable read (the range plus two weeks
 * before it, for the usual times), the front page and exam calendar for
 * exams, the invitations list, and at most three invitations opened. Only
 * invitations already read are opened, so nothing is marked read.
 */
import type { Invitation, InvitationListing, ScheduleLesson, UpcomingExam, WilmaClient } from "@wilm-ai/wilma-client/core";
import { awaitingAnswer, finnishDateString, finnishParts, slotState } from "@wilm-ai/wilma-client/core";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import { WilmaAiError, parseIsoDate, type WilmaAccess } from "./vendor/wilmai/agent-data.js";
import { json } from "./vendor/wilmai/mcp-tools.js";

export const CALENDAR_MAX_DAYS = 31;
const DEFAULT_DAYS = 28;
/** Invitations opened per child to find a chosen time or a deadline. */
const OPEN_AT_MOST = 3;
/** Older invitations aren't opened: their sign-up is long over. */
const INVITATION_AGE_DAYS = 120;
/** A start or finish this many minutes off the usual makes a day unusual (as in WilmAI Home). */
const OFF_BY_MINUTES = 30;

export const calendarSchema = z.object({
  student: z.string().optional().describe("Name or student number. Default: every child."),
  from: z.string().optional().describe("YYYY-MM-DD, default today."),
  to: z.string().optional().describe(`YYYY-MM-DD, default four weeks on. At most ${CALENDAR_MAX_DAYS} days.`),
});

export interface CalendarEvent {
  date: string;
  kind: "exam" | "no-lessons" | "hours" | "invitation" | "sign-up-ends";
  time?: string;
  end?: string;
  title?: string;
  topic?: string;
  messageId?: number;
  start?: string;
  usualStart?: string;
  usualEnd?: string;
}

type Range = { from: string; to: string };

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
/** 0 = Monday ... 6 = Sunday */
const weekday = (iso: string) => (new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7;
const mondayOf = (iso: string) => addDays(iso, -weekday(iso));
const minutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};
const two = (n: number) => String(n).padStart(2, "0");
function wallClock(date: Date): { date: string; time: string } {
  const p = finnishParts(date);
  return { date: `${p.year}-${two(p.month)}-${two(p.day)}`, time: `${two(p.hour)}:${two(p.minute)}` };
}

export function calendarRange(args: { from?: string; to?: string }, today: string): Range {
  const from = args.from ? parseIsoDate(args.from) : today;
  let to = args.to ? parseIsoDate(args.to) : addDays(from, DEFAULT_DAYS - 1);
  if (to < from) throw new WilmaAiError("invalid_argument", `The period ends (${to}) before it starts (${from}).`);
  if (to > addDays(from, CALENDAR_MAX_DAYS - 1)) to = addDays(from, CALENDAR_MAX_DAYS - 1);
  return { from, to };
}

/** Each school day's first start and last end. */
function dayTimes(lessons: ScheduleLesson[]): Map<string, { start: string; end: string }> {
  const days = new Map<string, { start: string; end: string }>();
  for (const l of lessons) {
    const d = days.get(l.date);
    if (!d) days.set(l.date, { start: l.start, end: l.end });
    else {
      if (l.start < d.start) d.start = l.start;
      if (l.end > d.end) d.end = l.end;
    }
  }
  return days;
}

/** The most common value; on a tie, the one nearest `near`. */
function mostCommon(values: string[], near?: string): string | null {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  const best = Math.max(0, ...counts.values());
  const top = [...counts].filter(([, n]) => n === best).map(([v]) => v);
  if (top.length <= 1 || !near) return top[0] ?? null;
  return top.sort((a, b) => Math.abs(minutes(a) - minutes(near)) - Math.abs(minutes(b) - minutes(near)))[0];
}

/**
 * School days (Mon-Fri) without lessons, or starting or finishing 30 minutes
 * or more off that weekday's usual time (the most common one in the lessons
 * given). A week with no lessons at all isn't known (not published yet, or a
 * holiday the bulletins tell about), so its days aren't reported.
 */
export function unusualDays(lessons: ScheduleLesson[], days: string[]): CalendarEvent[] {
  const times = dayTimes(lessons);
  const all = [...times.entries()];
  const overallStart = mostCommon(all.map(([, d]) => d.start)) ?? undefined;
  const overallEnd = mostCommon(all.map(([, d]) => d.end)) ?? undefined;
  const usual = new Map<number, { start: string; end: string }>();
  for (let w = 0; w < 5; w++) {
    const same = all.filter(([date]) => weekday(date) === w).map(([, d]) => d);
    const start = mostCommon(same.map((d) => d.start), overallStart);
    const end = mostCommon(same.map((d) => d.end), overallEnd);
    if (start && end) usual.set(w, { start, end });
  }
  const knownWeek = (date: string) => [0, 1, 2, 3, 4].some((i) => times.has(addDays(mondayOf(date), i)));
  const out: CalendarEvent[] = [];
  for (const date of days) {
    if (weekday(date) > 4 || !knownWeek(date)) continue;
    const day = times.get(date);
    if (!day) {
      out.push({ date, kind: "no-lessons" });
      continue;
    }
    const norm = usual.get(weekday(date));
    if (!norm) continue;
    const event: CalendarEvent = { date, kind: "hours" };
    if (Math.abs(minutes(day.start) - minutes(norm.start)) >= OFF_BY_MINUTES) Object.assign(event, { start: day.start, usualStart: norm.start });
    if (Math.abs(minutes(day.end) - minutes(norm.end)) >= OFF_BY_MINUTES) Object.assign(event, { end: day.end, usualEnd: norm.end });
    if (event.start || event.end) out.push(event);
  }
  return out;
}

/** Exams in the range, at their own start time or their lesson's. */
export function examEvents(exams: UpcomingExam[], lessons: ScheduleLesson[], range: Range): CalendarEvent[] {
  return exams
    .filter((e) => e.date >= range.from && e.date <= range.to)
    .map((e) => {
      const lesson = lessons.find(
        (l) => l.date === e.date && (e.subjectCode ? l.subjectCode === e.subjectCode : l.subject === e.subject),
      );
      const time = e.time ?? lesson?.start ?? undefined;
      return {
        date: e.date,
        kind: "exam" as const,
        ...(time ? { time } : {}),
        ...(lesson && time === lesson.start ? { end: lesson.end } : {}),
        title: e.name && e.name !== e.subject ? `${e.subject}: ${e.name}` : e.subject || e.name,
        ...(e.topic ? { topic: e.topic } : {}),
      };
    });
}

/** "29.01.2027 13:00" or "29.1.2027", as Wilma's lists write a time. */
export function parseWilmaMinute(text: string | null): { date: string; time?: string } | null {
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s+(\d{1,2})[:.](\d{2}))?$/.exec((text ?? "").trim());
  if (!m) return null;
  const date = `${m[3]}-${two(Number(m[2]))}-${two(Number(m[1]))}`;
  return m[4] ? { date, time: `${two(Number(m[4]))}:${m[5]}` } : { date };
}

type Listing = Pick<InvitationListing, "status" | "extra"> & { message: Pick<InvitationListing["message"], "wilmaId" | "subject" | "unread" | "sentAt"> };

/**
 * The time the family signed up for, from the list ("Applied" with Wilma's
 * time) or from an opened invitation (a slot this or the other guardian
 * chose), else an open invitation's sign-up deadline.
 */
export function invitationEvents(listings: Listing[], opened: Map<number, Invitation>, range: Range, now: Date): CalendarEvent[] {
  const out: CalendarEvent[] = [];
  for (const { message, status, extra } of listings) {
    const base = { title: message.subject, messageId: message.wilmaId };
    const invitation = opened.get(message.wilmaId);
    if (invitation) {
      const chosen = invitation.slots.filter((s) => (s.selected || s.selectedByOther) && s.start);
      for (const slot of chosen) {
        const start = wallClock(slot.start!);
        const end = slot.end ? wallClock(slot.end) : null;
        out.push({ date: start.date, kind: "invitation", time: start.time, ...(end && end.date === start.date ? { end: end.time } : {}), ...base });
      }
      if (!chosen.length && awaitingAnswer(invitation, now)) {
        const ends = invitation.slots
          .filter((s) => slotState(s, now, invitation) === "open" && s.enrollEnd)
          .map((s) => s.enrollEnd!)
          .sort((a, b) => a.getTime() - b.getTime());
        if (ends.length) {
          const last = wallClock(ends[0]);
          // A deadline at midnight is the end of the day before, as Wilma shows it
          out.push(
            last.time === "00:00"
              ? { date: addDays(last.date, -1), kind: "sign-up-ends", ...base }
              : { date: last.date, kind: "sign-up-ends", time: last.time, ...base },
          );
        }
      }
      continue;
    }
    if (status === "Applied") {
      const at = parseWilmaMinute(extra);
      if (at) out.push({ date: at.date, kind: "invitation", ...(at.time ? { time: at.time } : {}), ...base });
    }
  }
  return out.filter((e) => e.date >= range.from && e.date <= range.to);
}

/** Which invitations to open: not answered or closed by the list, recent, already read, at most three. */
function toOpen(listings: Listing[], now: Date): { open: Listing[]; unopened: Listing[] } {
  const since = now.getTime() - INVITATION_AGE_DAYS * 86_400_000;
  const pending = listings.filter((l) => l.status !== "Applied" && l.status !== "ExpiredReg" && l.message.sentAt.getTime() >= since);
  const open = pending.filter((l) => !l.message.unread).slice(0, OPEN_AT_MOST);
  return { open, unopened: pending.filter((l) => !open.includes(l)) };
}

async function childCalendar(client: WilmaClient, range: Range, now: Date) {
  const [lessons, exams, listings] = await Promise.all([
    client.schedule.list({ from: addDays(mondayOf(range.from), -14), to: range.to }),
    client.exams.upcoming(),
    client.invitations.list(),
  ]);
  const { open, unopened } = toOpen(listings, now);
  const opened = new Map<number, Invitation>();
  await Promise.all(
    open.map(async (l) => {
      const invitation = (await client.messages.get(l.message.wilmaId)).invitation;
      if (invitation) opened.set(l.message.wilmaId, invitation);
    }),
  );
  const days: string[] = [];
  for (let d = range.from; d <= range.to; d = addDays(d, 1)) days.push(d);
  const events = [...examEvents(exams, lessons, range), ...unusualDays(lessons, days), ...invitationEvents(listings, opened, range, now)].sort(
    (a, b) => a.date.localeCompare(b.date) || (a.time ?? "").localeCompare(b.time ?? ""),
  );
  return {
    events,
    ...(unopened.length ? { unopenedInvitations: unopened.map((l) => ({ messageId: l.message.wilmaId, subject: l.message.subject })) } : {}),
  };
}

export async function calendarWith(
  access: Pick<WilmaAccess, "selectStudents" | "client">,
  args: z.infer<typeof calendarSchema>,
  now: () => Date = () => new Date(),
): Promise<CallToolResult> {
  const at = now();
  const range = calendarRange(args, finnishDateString(at));
  const selected = await access.selectStudents(args.student);
  const students = await Promise.all(
    selected.map(async (s) => ({
      student: { studentNumber: s.studentNumber, name: s.name },
      ...(await childCalendar(await access.client(s), range, at)),
    })),
  );
  return json({ ...range, students });
}
