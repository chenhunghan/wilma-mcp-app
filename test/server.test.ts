import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env.js";
import { createServer } from "../src/server.js";

async function connect(env = {} as Env) {
  const server = createServer("test", env, "https://wilma.example.workers.dev");
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(clientSide);
  return client;
}

describe("MCP server", () => {
  it("lists WilmAI's tools plus this server's own", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(
      [
        "wilma_absence_form",
        "wilma_account",
        "wilma_answer_invitation",
        "wilma_applications",
        "wilma_apply_leave",
        "wilma_calendar",
        "wilma_contacts",
        "wilma_find_school",
        "wilma_get_news_attachment",
        "wilma_get_printout",
        "wilma_gradebook",
        "wilma_grades",
        "wilma_homework",
        "wilma_invitation_slots",
        "wilma_leave_form",
        "wilma_lesson_notes",
        "wilma_lesson_notes_summary",
        "wilma_list_messages",
        "wilma_list_news",
        "wilma_list_printouts",
        "wilma_login",
        "wilma_logout",
        "wilma_message_form",
        "wilma_message_recipients",
        "wilma_read_message",
        "wilma_read_news",
        "wilma_reply_form",
        "wilma_report_absence",
        "wilma_schedule",
        "wilma_send_message",
        "wilma_send_reply",
        "wilma_summary",
        "wilma_upcoming_exams",
      ].sort(),
    );
    // No disk on a Worker: the attachment tools have no save option and stay read-only
    const printout = tools.find((t) => t.name === "wilma_get_printout")!;
    expect(Object.keys(printout.inputSchema.properties ?? {})).not.toContain("save");
    expect(printout.annotations?.readOnlyHint).toBe(true);
    // The calendar opens only invitations already read, so it changes nothing
    expect(tools.find((t) => t.name === "wilma_calendar")!.annotations?.readOnlyHint).toBe(true);
    // Tools that change Wilma say so, so apps ask before each call; their forms only read
    for (const name of ["wilma_answer_invitation", "wilma_report_absence", "wilma_apply_leave", "wilma_send_reply", "wilma_send_message"]) {
      const write = tools.find((t) => t.name === name)!;
      expect(write.annotations, name).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true });
    }
    for (const name of ["wilma_absence_form", "wilma_applications", "wilma_leave_form", "wilma_message_recipients", "wilma_message_form"]) {
      expect(tools.find((t) => t.name === name)!.annotations?.readOnlyHint, name).toBe(true);
    }
    // Opening a message to answer it marks it read, as wilma_read_message does
    expect(tools.find((t) => t.name === "wilma_reply_form")!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
  });

  it("asks for a turn under its kind's hourly limit before each change", async () => {
    const counted: string[] = [];
    const vault = { rateLimit: async (bucket: string) => (counted.push(bucket), { ok: false }), loginVersion: async () => 1 };
    const client = await connect({ VAULT: { idFromName: (n: string) => n, get: () => vault } } as unknown as Env);
    const student = "Aino";
    const calls = {
      wilma_answer_invitation: { student, message_id: 1, action: "decline" },
      wilma_report_absence: { student, date: "2027-01-07", reason: "83" },
      wilma_apply_leave: { student, form: "Leave", from: "2027-01-07", to: "2027-01-08", reason: "Trip", guardian: "Liisa Virtanen" },
      wilma_send_reply: { student, message_id: 1, mode: "private", text: "Hei" },
      wilma_send_message: { student, to: ["r_teacher=1"], recipients: ["Korhonen Sari"], subject: "Hei", text: "Hei" },
    };
    for (const [name, args] of Object.entries(calls)) {
      const { content } = await client.callTool({ name, arguments: args });
      expect((content as { text: string }[])[0].text, name).toMatch(/in the last hour, this server's limit. Nothing was sent/);
    }
    // Siblings' answers can't be mixed up, wherever they come from
    const { content } = await client.callTool({ name: "wilma_apply_leave", arguments: calls.wilma_apply_leave });
    expect((content as { text: string }[])[0].text).toMatch(/^Leave for Aino: /);
    counted.pop();
    expect(counted).toEqual(["invitation-answers", "absence-reports", "leave-applications", "messages", "messages"]);
  });

  it("finds schools without a login", async () => {
    const client = await connect();
    const result = await client.callTool({ name: "wilma_find_school", arguments: { query: "Espoo" } });
    const text = (result.content as { type: string; text: string }[])[0].text;
    expect(JSON.parse(text).wilmas[0].url).toBe("https://espoo.inschool.fi");
  });
});
