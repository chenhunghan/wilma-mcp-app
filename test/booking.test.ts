import { finnishTime, SessionEndedError } from "@wilm-ai/wilma-client/core";
import { NotOfferedError, WriteUnconfirmedError } from "@wilm-ai/wilma-client/write";
import { describe, expect, it, vi } from "vitest";
import { answerInvitationWith, finnishMinute, invitationSlotsWith, type InvitationWrites } from "../src/booking.js";

const NOW = finnishTime(2027, 1, 10, 12, 0);

function slot(id: string, hour: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    start: finnishTime(2027, 1, 20, hour, 0),
    end: finnishTime(2027, 1, 20, hour, 15),
    enrollStart: finnishTime(2027, 1, 1, 8, 0),
    enrollEnd: finnishTime(2027, 1, 18, 23, 59),
    cancelUntil: finnishTime(2027, 1, 18, 23, 59),
    info: "",
    subject: "Vanhempainvartti",
    maxPeople: 1,
    peopleCount: 0,
    selected: false,
    selectedByOther: null,
    wilmaState: "available",
    canDecline: true,
    declined: false,
    ...extra,
  };
}

function invitation(slots: ReturnType<typeof slot>[], extra: Record<string, unknown> = {}) {
  return { mustApply: true, canDecline: true, declined: false, slots, ...extra };
}

function setup(inv: ReturnType<typeof invitation> | null) {
  const client = { messages: { get: vi.fn(async () => ({ subject: "Vanhempainvartit", invitation: inv })) } };
  const access = {
    selectStudents: vi.fn(async () => [{ studentNumber: "123", name: "Aino Virtanen", account: 0 }]),
    client: vi.fn(async () => client),
  };
  const writes: InvitationWrites = {
    answer: vi.fn(async (_c, _m, slotId, action) => ({
      notice: "Tallennettu",
      invitation: invitation([slot(slotId, 14, { selected: action === "apply", peopleCount: action === "apply" ? 1 : 0 })]),
    })) as unknown as InvitationWrites["answer"],
    decline: vi.fn(async (_c, _m, opts) => ({
      notice: "Tallennettu",
      invitation: invitation([slot("a", 14)], { declined: !opts?.undo }),
    })) as unknown as InvitationWrites["decline"],
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { access: access as any, writes, client };
}

const text = (r: { content: unknown }) => (r.content as { text: string }[])[0].text;

describe("invitation slots", () => {
  it("lists every slot with its state for the user to choose", async () => {
    const { access } = setup(
      invitation([slot("a", 14), slot("b", 15, { peopleCount: 1 }), slot("c", 16, { enrollStart: finnishTime(2027, 1, 15, 8, 0) })]),
    );
    const result = await invitationSlotsWith(access, { student: "Aino", message_id: 5 }, () => NOW);
    const data = JSON.parse(text(result));
    expect(data.open).toBe(1);
    expect(data.slots.map((s: { id: string; state: string }) => [s.id, s.state])).toEqual([
      ["a", "open"],
      ["b", "full"],
      ["c", "not-yet"],
    ]);
    expect(data.slots[0]).toMatchObject({ start: "2027-01-20 14:00", end: "2027-01-20 14:15", places: "0/1" });
    expect(data.slots[2].opens).toBe("2027-01-15 08:00");
  });

  it("says when the message isn't an invitation", async () => {
    const { access } = setup(null);
    const result = await invitationSlotsWith(access, { student: "Aino", message_id: 5 }, () => NOW);
    expect(result.isError).toBe(true);
  });
});

describe("answering an invitation", () => {
  it("formats Finnish wall-clock minutes", () => {
    expect(finnishMinute(finnishTime(2027, 7, 1, 9, 5))).toBe("2027-07-01 09:05");
  });

  it("signs up for the slot the user chose", async () => {
    const { access, writes } = setup(invitation([slot("a", 14)]));
    const result = await answerInvitationWith(
      access,
      { student: "Aino", message_id: 5, action: "apply", slot_id: "a", start: "2027-01-20 14:00" },
      writes,
      () => NOW,
    );
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(text(result))).toMatchObject({ done: true, state: "chosen", slot: { start: "2027-01-20 14:00" } });
    expect(writes.answer).toHaveBeenCalledOnce();
  });

  it("refuses when the time doesn't match the slot, without sending", async () => {
    const { access, writes } = setup(invitation([slot("a", 14)]));
    const result = await answerInvitationWith(
      access,
      { student: "Aino", message_id: 5, action: "apply", slot_id: "a", start: "2027-01-20 15:00" },
      writes,
      () => NOW,
    );
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/starts 2027-01-20 14:00, not 2027-01-20 15:00.*Nothing was sent/);
    expect(writes.answer).not.toHaveBeenCalled();
  });

  it("needs a slot and its time to sign up or cancel", async () => {
    const { access, writes } = setup(invitation([slot("a", 14)]));
    const result = await answerInvitationWith(access, { student: "Aino", message_id: 5, action: "apply", slot_id: "a" }, writes, () => NOW);
    expect(result.isError).toBe(true);
    expect(writes.answer).not.toHaveBeenCalled();
  });

  it("doesn't send again for a time already chosen", async () => {
    const { access, writes } = setup(invitation([slot("a", 14, { selected: true, wilmaState: "selected-cancellable" })]));
    const result = await answerInvitationWith(
      access,
      { student: "Aino", message_id: 5, action: "apply", slot_id: "a", start: "2027-01-20T14:00" },
      writes,
      () => NOW,
    );
    expect(JSON.parse(text(result))).toMatchObject({ alreadyDone: true });
    expect(writes.answer).not.toHaveBeenCalled();
  });

  it("explains a slot that can't be taken: the family has another time", async () => {
    const { access, writes } = setup(
      invitation([slot("a", 14, { selected: true, wilmaState: "selected-cancellable" }), slot("b", 15)]),
    );
    const result = await answerInvitationWith(
      access,
      { student: "Aino", message_id: 5, action: "apply", slot_id: "b", start: "2027-01-20 15:00" },
      writes,
      () => NOW,
    );
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/already has another time/);
    expect(writes.answer).not.toHaveBeenCalled();
  });

  it("cancels the family's own time", async () => {
    const { access, writes } = setup(invitation([slot("a", 14, { selected: true, peopleCount: 1, wilmaState: "selected-cancellable" })]));
    const result = await answerInvitationWith(
      access,
      { student: "Aino", message_id: 5, action: "cancel", slot_id: "a", start: "2027-01-20 14:00" },
      writes,
      () => NOW,
    );
    expect(JSON.parse(text(result))).toMatchObject({ done: true, state: "open" });
  });

  it("declines and takes it back", async () => {
    const { access, writes } = setup(invitation([slot("a", 14)]));
    const declined = await answerInvitationWith(access, { student: "Aino", message_id: 5, action: "decline" }, writes, () => NOW);
    expect(JSON.parse(text(declined))).toMatchObject({ done: true, declined: true });

    const again = setup(invitation([slot("a", 14)], { declined: true }));
    const already = await answerInvitationWith(again.access, { student: "Aino", message_id: 5, action: "decline" }, again.writes, () => NOW);
    expect(JSON.parse(text(already))).toMatchObject({ alreadyDone: true });
    expect(again.writes.decline).not.toHaveBeenCalled();
  });

  it.each([
    [new SessionEndedError("Wilma ended the session; nothing was sent. Prepare it again."), /Nothing was sent/],
    [new SessionEndedError(), /may have gone through: don't send it again/],
    [new NotOfferedError("Signing up isn't open for this time (closed)."), /Nothing was sent/],
    [new WriteUnconfirmedError("The invitation doesn't show the change yet."), /don't send it again/],
  ])("says whether anything reached Wilma: %s", async (err, expected) => {
    const { access, writes } = setup(invitation([slot("a", 14)]));
    vi.mocked(writes.answer).mockRejectedValueOnce(err);
    const result = await answerInvitationWith(
      access,
      { student: "Aino", message_id: 5, action: "apply", slot_id: "a", start: "2027-01-20 14:00" },
      writes,
      () => NOW,
    );
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(expected);
    expect(writes.answer).toHaveBeenCalledOnce();
  });
});
