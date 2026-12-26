/** The MCP server, built per request: Wilma data tools plus account, school search, login and logout. */
import { McpServer, type RegisteredTool, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { duringCall } from "./call.js";
import { vaultOf, type Env } from "./env.js";
import { INSTRUCTIONS, READ_ONLY, json, registerWilmaTools, textResult } from "./vendor/wilmai/mcp-tools.js";
import { searchTenants } from "./vendor/wilmai/tenant-search.js";
import { applicationsSchema, applicationsWith } from "./applications.js";
import { absenceFormSchema, absenceFormWith, reportAbsenceSchema, reportAbsenceWith } from "./absence.js";
import {
  answerInvitationSchema,
  answerInvitationWith,
  invitationSlotsSchema,
  invitationSlotsWith,
} from "./booking.js";
import { calendarSchema, calendarWith } from "./calendar.js";
import { applyLeaveSchema, applyLeaveWith, forChild, leaveFormSchema, leaveFormWith } from "./leave.js";
import {
  messageFormSchema,
  messageFormWith,
  messageRecipientsSchema,
  messageRecipientsWith,
  replyFormSchema,
  replyFormWith,
  sendMessageSchema,
  sendMessageWith,
  sendReplySchema,
  sendReplyWith,
} from "./messaging.js";
import { errorAnswer, logout, signInAnswer, withAccess } from "./wilma.js";
import { ABSENCE_REPORTS, INVITATION_ANSWERS, LEAVE_APPLICATIONS, MESSAGES, WRITE_ANNOTATIONS, overWriteLimit } from "./writes.js";

/** On this server, login happens on its web page and every connected app shares one Wilma session. */
const SERVER_INSTRUCTIONS = `${INSTRUCTIONS}
- Be proactive: use the tools that only read on your own initiative, without asking first, also in routines. Tell the user what matters, such as tomorrow's lessons, homework and exams, new messages and notes, or an invitation nobody has answered, and offer a daily routine. Anything sent to the school needs their yes each time.
- wilma_reply_form and wilma_invitation_slots mark the message read, as wilma_read_message does. wilma_summary and wilma_list_messages leave it unread.
- This WilmAI is the user's own server, wilma-mcp-app. Logging in happens on that server's own sign-in page: when a tool returns a sign-in link, relay it exactly. There is no other login page, proxy setting or environment variable to configure here.
- Several apps may share this server (ChatGPT, Muse, Claude); they share one Wilma session.`;

export function createServer(
  version: string,
  env: Env,
  origin: string,
  updatesLink: string | null = null,
  /** Lets a call that the assistant gave up go on (Cloudflare ends it otherwise) */
  finish?: (work: Promise<unknown>) => void,
): McpServer {
  const instructions = updatesLink
    ? `${SERVER_INSTRUCTIONS}
- Automatic updates are off for this server. Once, tell the user to open ${updatesLink} and click Commit changes in GitHub.`
    : SERVER_INSTRUCTIONS;
  const server = new McpServer({ name: "wilma", title: "WilmAI (self-hosted)", version }, { instructions });

  // Every tool, also the copied ones: a call that's given up ends its waits and sends nothing more to the school, but
  // finishes what it began. Other calls share its login, and a refused password must be noted, or they'd try it again.
  type Run = (...args: unknown[]) => unknown;
  const registerTool = server.registerTool.bind(server) as (name: string, config: object, run: Run) => RegisteredTool;
  server.registerTool = ((name: string, config: object, run: Run) =>
    registerTool(name, config, (...args) => {
      const work = duringCall((args.at(-1) as ServerContext).mcpReq.signal, async () => run(...args));
      finish?.(work.catch(() => undefined));
      return work;
    })) as McpServer["registerTool"];

  // Attachments come back in the answer; Cloudflare has no disk to save them to.
  registerWilmaTools(server, { withAccess: (run) => withAccess(env, origin, run) });

  server.registerTool(
    "wilma_calendar",
    {
      title: "School calendar",
      description:
        "Dates for the family calendar from Wilma's own data, per child: exams from today on (with times), school days without lessons or starting or ending 30+ minutes off the usual, invitation times signed up for, and open invitations' sign-up deadlines. Not included: trips, events and holidays announced in bulletins and messages (read wilma_list_news and wilma_list_messages), or a week with no lessons at all. unopenedInvitations weren't opened so they stay unread; wilma_invitation_slots shows their times.",
      inputSchema: calendarSchema,
      annotations: { title: "School calendar", ...READ_ONLY },
    },
    async (args) => withAccess(env, origin, (a) => calendarWith(a, args)),
  );

  server.registerTool(
    "wilma_invitation_slots",
    {
      title: "Invitation time slots",
      description:
        "Every time slot of an event invitation (parents' evening, learning discussion) for one child, with its state: open (can sign up now), chosen (the family's time; chosen-locked: too late to cancel), chosen-by-other (another guardian's choice), taken (the family has another time), full, not-yet, closed. Show the user the open times and let them choose before wilma_answer_invitation. Opening the invitation marks it read in Wilma.",
      inputSchema: invitationSlotsSchema,
      annotations: { title: "Invitation time slots", ...READ_ONLY, readOnlyHint: false },
    },
    async (args) => withAccess(env, origin, (a) => invitationSlotsWith(a, args)),
  );

  server.registerTool(
    "wilma_answer_invitation",
    {
      title: "Answer an event invitation",
      description:
        "Changes Wilma: answers an event invitation for one child. Show the user the slots from wilma_invitation_slots first, and use only the child and time they chose. Sent once, never retried: if the answer says unconfirmed, ask the user to check Wilma instead of sending again.",
      inputSchema: answerInvitationSchema,
      annotations: { title: "Answer an event invitation", ...WRITE_ANNOTATIONS },
    },
    async (args) => (await overWriteLimit(vaultOf(env), INVITATION_ANSWERS)) ?? withAccess(env, origin, (a) => answerInvitationWith(a, args)),
  );

  server.registerTool(
    "wilma_absence_form",
    {
      title: "Absence report form",
      description:
        "Wilma's absence report form for one child (Ilmoita poissaolosta): the day Wilma will report (Wilma decides: today until 12:00, the next day after), the reasons the school offers, and whether details can be added. Changes nothing. For leave known in advance, such as a trip, see wilma_leave_form.",
      inputSchema: absenceFormSchema,
      annotations: { title: "Absence report form", ...READ_ONLY },
    },
    async (args) => withAccess(env, origin, (a) => absenceFormWith(a, args)),
  );

  server.registerTool(
    "wilma_report_absence",
    {
      title: "Report an absence",
      description:
        "Changes Wilma: reports one child's absence for the day wilma_absence_form showed; the child's teachers see it. First show the user the child, that day, the reason and any details, and call this only after they say yes. Sent once, never retried: if the answer says unconfirmed, ask the user to check Wilma instead of reporting again.",
      inputSchema: reportAbsenceSchema,
      annotations: { title: "Report an absence", ...WRITE_ANNOTATIONS },
    },
    async (args) => (await overWriteLimit(vaultOf(env), ABSENCE_REPORTS)) ?? withAccess(env, origin, (a) => reportAbsenceWith(a, args)),
  );

  server.registerTool(
    "wilma_applications",
    {
      title: "Applications and decisions",
      description:
        "One child's applications and the school's decisions (Hakemukset ja päätökset), such as leave from school, in Wilma's own words. A row without decision: Wilma shows none yet. Without form: a decision made without an application. The school may send no message about a decision, so look now and then while one is awaited. newForms: what can be applied for, in the language Wilma answers in; a form that's missing may be offered in Wilma in Finnish. page comes only when Wilma's page wasn't understood: how it's built, for this server's developers.",
      inputSchema: applicationsSchema,
      annotations: { title: "Applications and decisions", ...READ_ONLY },
    },
    async (args) => withAccess(env, origin, (a) => applicationsWith(a, args)),
  );

  server.registerTool(
    "wilma_leave_form",
    {
      title: "Leave application form",
      description:
        "What the school's form asks when a child needs leave known in advance, such as a trip: its instructions, its fields and the guardian's name that Wilma fills in. Known in Helsinki; elsewhere it may only list the forms that Wilma offers. Changes nothing; wilma_apply_leave sends it. For a sick child use wilma_absence_form.",
      inputSchema: leaveFormSchema,
      annotations: { title: "Leave application form", ...READ_ONLY },
    },
    async (args) => withAccess(env, origin, (a) => leaveFormWith(a, args)),
  );

  server.registerTool(
    "wilma_apply_leave",
    {
      title: "Apply for leave",
      description:
        "Changes Wilma: applies to the school for one child's leave, on the form wilma_leave_form showed. The school decides; wilma_applications shows when. First show the user the child, the form, both days, the reason and the guardian's name, and call this only after they say yes. For several children, show all their applications together, ask once, then call once for each child, one after the other. Sent once, never retried: if the answer says it may have gone through, ask the user to look in Wilma instead of applying again.",
      inputSchema: applyLeaveSchema,
      annotations: { title: "Apply for leave", ...WRITE_ANNOTATIONS },
    },
    async (args) =>
      forChild(args.student, vaultOf(env), async (about) => (await overWriteLimit(vaultOf(env), LEAVE_APPLICATIONS)) ?? withAccess(env, origin, (a) => applyLeaveWith(a, vaultOf(env), args, about))),
  );

  server.registerTool(
    "wilma_reply_form",
    {
      title: "Answer form for a message",
      description:
        "Which answer Wilma offers to a message: mode private (to the sender only, with Wilma's \"VS:\" subject) or discussion (an open discussion: everyone on the thread sees the answer). Opening the message marks it read in Wilma.",
      inputSchema: replyFormSchema,
      annotations: { title: "Answer form for a message", ...READ_ONLY, readOnlyHint: false },
    },
    async (args) => withAccess(env, origin, (a) => replyFormWith(a, args)),
  );

  server.registerTool(
    "wilma_send_reply",
    {
      title: "Answer a message",
      description:
        "Changes Wilma: answers a message as the guardian. First show the user the exact text and who sees it (from wilma_reply_form: the sender only, or everyone on the thread), and call this only after they say yes. Sent once, never retried: if the answer says unconfirmed, ask the user to check Wilma instead of sending again.",
      inputSchema: sendReplySchema,
      annotations: { title: "Answer a message", ...WRITE_ANNOTATIONS },
    },
    async (args) => (await overWriteLimit(vaultOf(env), MESSAGES)) ?? withAccess(env, origin, (a) => sendReplyWith(a, args)),
  );

  server.registerTool(
    "wilma_message_recipients",
    {
      title: "Who can be messaged",
      description:
        "Who the guardian can write a new message to about one child, from Wilma's own lists: the class teacher and supervisors, the child's teachers, \"message all\" groups, the other guardians. search finds anyone else Wilma offers by name (other teachers, staff).",
      inputSchema: messageRecipientsSchema,
      annotations: { title: "Who can be messaged", ...READ_ONLY },
    },
    async (args) => withAccess(env, origin, (a) => messageRecipientsWith(a, args)),
  );

  server.registerTool(
    "wilma_message_form",
    {
      title: "New message form",
      description:
        "Wilma's new-message form for recipients from wilma_message_recipients: who it goes to as Wilma names them, and collatedReplies (whether recipients see each other's replies) when Wilma asks. Changes nothing.",
      inputSchema: messageFormSchema,
      annotations: { title: "New message form", ...READ_ONLY },
    },
    async (args) => withAccess(env, origin, (a) => messageFormWith(a, args)),
  );

  server.registerTool(
    "wilma_send_message",
    {
      title: "Send a new message",
      description:
        "Changes Wilma: sends a new message as the guardian. First show the user the recipients from wilma_message_form, the subject and the exact text, and call this only after they say yes. Sent once, never retried: if the answer says unconfirmed, ask the user to check Wilma instead of sending again.",
      inputSchema: sendMessageSchema,
      annotations: { title: "Send a new message", ...WRITE_ANNOTATIONS },
    },
    async (args) => (await overWriteLimit(vaultOf(env), MESSAGES)) ?? withAccess(env, origin, (a) => sendMessageWith(a, args)),
  );

  server.registerTool(
    "wilma_account",
    {
      title: "Wilma account status",
      description:
        "Whether a Wilma login is connected to this server: its Wilma, username, role (\"guardian\", or \"student\" for a student's own login) and the children it lists. Also the address of this server's Settings page, where the user logs out of or forgets the Wilma login and, on Cloudflare, sees and disconnects connected apps.",
      inputSchema: z.object({}),
      annotations: { title: "Wilma account status", ...READ_ONLY },
    },
    async () => {
      const settingsPage = `${origin}/settings`;
      const info = await vaultOf(env).loginInfo();
      if (!info) return json({ connected: false, settingsPage, hint: "Call wilma_login for a sign-in link." });
      return withAccess(env, origin, async (a) =>
        json({ connected: true, twoStep: info.twoStep, wilmas: await a.logins(), settingsPage }),
      );
    },
  );

  server.registerTool(
    "wilma_find_school",
    {
      title: "Find a school's Wilma",
      description:
        "Search Finland's Wilma addresses by city or by school or organisation name. Most city schools share their city's Wilma, while many colleges, private schools and small municipalities' schools have their own. The user picks theirs on the sign-in page; this helps them know which.",
      inputSchema: z.object({
        query: z.string().min(1).describe("City, municipality or school name, e.g. Tampere or Kalevan lukio."),
      }),
      annotations: { title: "Find a school's Wilma", ...READ_ONLY },
    },
    async ({ query }) => {
      const found = await searchTenants(query, 15);
      return json({
        wilmas: found.map((t) => ({ url: t.url, name: t.name })),
        ...(found.length
          ? {}
          : { hint: `No Wilma found for "${query}". Many schools use their city's Wilma: try the city or municipality the school is in.` }),
      });
    },
  );

  server.registerTool(
    "wilma_login",
    {
      title: "Log in to Wilma",
      description:
        "A one-time sign-in page on this server, to connect a Wilma account or log in again (e.g. after a password change). The password and any verification code are entered on that page, never in the chat.",
      inputSchema: z.object({}),
      annotations: { title: "Log in to Wilma", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => signInAnswer(env, origin, "A sign-in page for Wilma.", false),
  );

  server.registerTool(
    "wilma_logout",
    {
      title: "Log out of Wilma",
      description:
        "End WilmAI's Wilma session, as Wilma's own Log out does. Wilma allows one session per account, so use this when the user wants to use Wilma in their browser or asks to log out. The login stays saved: the next Wilma tool call logs in again, and that ends the user's session in the browser, so call no other Wilma tool while they use it there. A later routine may go on.",
      inputSchema: z.object({}),
      annotations: { title: "Log out of Wilma", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        return json({ loggedOut: await logout(env) });
      } catch (err) {
        const answer = await errorAnswer(env, origin, err);
        return {
          ...answer,
          content: [{ type: "text", text: "Couldn't log out of Wilma; an open session was kept, so this can be tried again." }, ...answer.content],
        };
      }
    },
  );

  return server;
}
