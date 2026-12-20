/**
 * While a Deploy-button copy lacks its update workflow, the build sets
 * UPDATES_OFF ("owner/repo#branch", or "unknown"), the server's instructions
 * ask the assistant to pass on `/updates/<token>`, and that link opens
 * GitHub's editor with the workflow filled in. The token keeps the copy's
 * repository name from anyone who only guesses the path.
 */
import { Sealer } from "./crypto.js";
import { encryptionKey, type Env } from "./env.js";
import { page } from "./html.js";
import { prefilledUrl, TEMPLATE_PATH, WORKFLOW_PATH } from "../scripts/update-link.mjs";

const PREFIX = "/updates/";

async function token(env: Env): Promise<string> {
  const signed = await new Sealer(() => encryptionKey(env)).sign("updates-link");
  return signed.split(".")[1].slice(0, 16);
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** The link the instructions carry, or null while automatic updates are on. */
export async function updatesLink(env: Env, origin: string): Promise<string | null> {
  return env.UPDATES_OFF ? `${origin}${PREFIX}${await token(env)}` : null;
}

export async function handleUpdates(request: Request, env: Env, template: string): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (!env.UPDATES_OFF || !pathname.startsWith(PREFIX) || !sameText(pathname.slice(PREFIX.length), await token(env))) {
    return new Response("Not found", { status: 404 });
  }
  // Repository names can't hold "#"; branch names can
  const cut = env.UPDATES_OFF.indexOf("#");
  const repo = cut < 0 ? env.UPDATES_OFF : env.UPDATES_OFF.slice(0, cut);
  const branch = cut < 0 ? "" : env.UPDATES_OFF.slice(cut + 1);
  const url = repo === "unknown" ? null : prefilledUrl(repo, branch || "main", template);
  if (url) {
    return new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
  }
  return page({
    title: "Turn on automatic updates",
    body: `<h1>Turn on automatic updates</h1>
<ol class="steps">
<li>On GitHub, open your copy of wilma-mcp-app (the repository Cloudflare made when you deployed).</li>
<li>Add a file named <code>${WORKFLOW_PATH}</code> with the contents of <code>${TEMPLATE_PATH}</code> from that repository (also on <a href="https://github.com/chenhunghan/wilma-mcp-app/blob/main/${TEMPLATE_PATH}">GitHub</a>).</li>
<li>Click <strong>Commit changes</strong>.</li>
</ol>
<p class="muted">From then on your copy checks for a new release every Monday, and Cloudflare redeploys your server.</p>`,
  });
}
