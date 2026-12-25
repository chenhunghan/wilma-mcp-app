import { describe, expect, it, vi } from "vitest";
import { duringCall } from "../src/call.js";
import { ABSENCE_REPORTS, INVITATION_ANSWERS, MESSAGES, overWriteLimit, sendOnce } from "../src/writes.js";

const text = (r: { content: unknown }) => (r.content as { text: string }[])[0].text;

describe("the hourly limit on writes", () => {
  it("counts each write in its own kind's bucket", async () => {
    const vault = { rateLimit: vi.fn(async () => ({ ok: true as const })) };
    expect(await overWriteLimit(vault, ABSENCE_REPORTS)).toBeNull();
    expect(await overWriteLimit(vault, INVITATION_ANSWERS)).toBeNull();
    expect(await overWriteLimit(vault, MESSAGES)).toBeNull();
    expect(vault.rateLimit.mock.calls).toEqual([
      ["absence-reports", ABSENCE_REPORTS.limit, 3_600_000],
      ["invitation-answers", 20, 3_600_000],
      ["messages", MESSAGES.limit, 3_600_000],
    ]);
  });

  it("refuses past the limit and says nothing was sent", async () => {
    const vault = { rateLimit: vi.fn(async () => ({ ok: false as const, retryAfterMs: 1000 })) };
    const result = await overWriteLimit(vault, ABSENCE_REPORTS);
    expect(result?.isError).toBe(true);
    expect(text(result!)).toBe(
      `${ABSENCE_REPORTS.limit} absence reports were tried in the last hour, this server's limit. Nothing was sent; try again later.`,
    );
  });
});

describe("a call that the assistant has given up", () => {
  it("sends nothing any more", async () => {
    const send = vi.fn(async () => "sent");
    await expect(duringCall(AbortSignal.abort(), () => sendOnce(send))).rejects.toThrow("Nothing was sent");
    expect(send).not.toHaveBeenCalled();
    expect(await duringCall(new AbortController().signal, () => sendOnce(send))).toBe("sent");
  });
});
