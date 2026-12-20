/**
 * The MCP server: WilmAI's Wilma tools (copied from wilma-cli, the same JSON
 * as `wilma mcp`), plus this server's own account, school search, login and
 * logout tools. Built per request (the Worker is stateless between requests).
 */
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { Sealer } from "./crypto.js";
import { encryptionKey, vaultOf, type Env } from "./env.js";
import { createSignInLink } from "./signin-link.js";
import { LIMITS } from "./vault.js";
import { INSTRUCTIONS, READ_ONLY, json, registerWilmaTools, textResult } from "./vendor/wilmai/mcp-tools.js";
import { searchTenants } from "./vendor/wilmai/tenant-search.js";
import { errorAnswer, logout, withAccess } from "./wilma.js";

/** What differs from the local server, said once to the assistant. */
const WORKER_INSTRUCTIONS = `${INSTRUCTIONS}
- This WilmAI runs on the user's own Cloudflare Worker, not on their computer. Logging in happens on the Worker's own sign-in page: when a tool returns a sign-in link, relay it exactly. There is no local login page, proxy setting or environment variable to configure here.
- Several apps may share this Worker (ChatGPT, Muse, Claude); they share one Wilma session.`;

export function createServer(version: string, env: Env, origin: string): McpServer {
  const server = new McpServer(
    { name: "wilma", title: "WilmAI (self-hosted)", version },
    { instructions: WORKER_INSTRUCTIONS },
  );

  // Attachments come back in the answer; there's no disk to save them to.
  registerWilmaTools(server, { withAccess: (run) => withAccess(env, origin, run) });

  server.registerTool(
    "wilma_account",
    {
      title: "Wilma account status",
      description:
        "Whether a Wilma login is connected to this server: its Wilma, username, role (\"guardian\", or \"student\" for a student's own login) and the children it lists.",
      inputSchema: z.object({}),
      annotations: { title: "Wilma account status", ...READ_ONLY },
    },
    async () => {
      const info = await vaultOf(env).loginInfo();
      if (!info) return json({ connected: false, hint: "Call wilma_login for a sign-in link." });
      return withAccess(env, origin, async (a) =>
        json({ connected: true, twoStep: info.twoStep, wilmas: await a.logins() }),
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
    async () => {
      const link = await createSignInLink(vaultOf(env), new Sealer(() => encryptionKey(env)), origin);
      return textResult(
        `Ask the user to open this sign-in page (valid ${LIMITS.signInMs / 60_000} minutes) and log in to Wilma there:\n${link}\nThen try again.`,
      );
    },
  );

  server.registerTool(
    "wilma_logout",
    {
      title: "Log out of Wilma",
      description:
        "End WilmAI's Wilma session, as Wilma's own Log out does. Wilma allows one session per account, so use this when the user wants to use Wilma in their browser or asks to log out. The login stays saved: the next Wilma tool call logs in again, and that ends the user's session in the browser, so don't call other Wilma tools afterwards unless the user asks.",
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
