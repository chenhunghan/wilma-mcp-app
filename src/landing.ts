/**
 * `/`: the setup page. How to add this wilma-mcp-app to ChatGPT, Muse or
 * Claude, with the address to copy. Public: it shows nothing about the login.
 */
import { keyBytes } from "./crypto.js";
import type { Env } from "./env.js";
import { LIMITS } from "./vault.js";
import { copyScript, escapeHtml, page } from "./html.js";

export const DISCLAIMER =
  "Independent open-source project, not affiliated with Visma or the official Wilma service. Built on WilmAI (wilm.ai).";

export async function landing(request: Request, env: Env, version: string): Promise<Response> {
  const origin = new URL(request.url).origin;
  const url = `${origin}/mcp`;
  const badKey =
    !!env.TOKEN_ENCRYPTION_KEY?.trim() &&
    (await keyBytes(env.TOKEN_ENCRYPTION_KEY).then(
      () => false,
      () => true,
    ));
  const warning = !env.OWNER_PASSPHRASE
    ? `<p class="error" role="alert">Almost ready: this wilma-mcp-app has no password yet. In the Cloudflare dashboard, open this Worker → Settings → Variables and Secrets, and add a secret named <code>OWNER_PASSPHRASE</code> with a password only you know, at least ${LIMITS.minPassphraseLength} characters long.</p>`
    : env.OWNER_PASSPHRASE.length < LIMITS.minPassphraseLength
      ? `<p class="error" role="alert">Not ready: the <code>OWNER_PASSPHRASE</code> secret is shorter than ${LIMITS.minPassphraseLength} characters, so sign-ins refuse it. Set a longer one in the Cloudflare dashboard.</p>`
    : badKey
      ? `<p class="error" role="alert">Not ready: the optional <code>TOKEN_ENCRYPTION_KEY</code> secret is too short. Use 64 hex characters (<code>openssl rand -hex 32</code>), or delete it to let wilma-mcp-app make its own key.</p>`
      : "";
  return page({
    title: "Set up wilma-mcp-app",
    body: `<h1>Your wilma-mcp-app is ready</h1>${warning}
<p>Ask your AI assistant about school: lessons, homework, exams, messages and bulletins from Wilma, for every child.</p>
<ol class="steps">
<li><strong>Copy your wilma-mcp-app address</strong>
<code class="url">${escapeHtml(url)}</code>
<button type="button" data-copy="${escapeHtml(url)}">Copy address</button></li>
<li><strong>Add it to your assistant</strong>
<p><em>ChatGPT:</em> turn on developer mode in Settings, then add an app with this address and OAuth sign-in.</p>
<p><em>Muse:</em> paste this into Muse:</p>
<code class="url">Install wilma-mcp-app. My Worker is ${escapeHtml(origin)}. Follow ${escapeHtml(origin)}/muse.md for the setup.</code>
<button type="button" class="secondary" data-copy="Install wilma-mcp-app. My Worker is ${escapeHtml(origin)}. Follow ${escapeHtml(origin)}/muse.md for the setup.">Copy Muse prompt</button>
<p><em>Claude:</em> <em>Customize → Connectors → Add custom connector</em>, paste the address.</p>
<p class="muted">Add it to as many assistants as you like: they share one Wilma login and one Wilma session.</p></li>
<li><strong>Connect</strong>
<p>A sign-in page opens: enter this wilma-mcp-app's password, then log in to your school's Wilma. If your account uses two-step verification, it asks for a code.</p></li>
<li><strong>Try it</strong>
<p>Ask: <em>"What do the kids have at school tomorrow?"</em></p></li>
</ol>
<p class="muted">Wilma allows one session per account: when this server logs in, Wilma logs you out in your browser. Ask your assistant to log out of Wilma to use it in the browser.</p>
<p class="muted">${DISCLAIMER} · wilma-mcp-app ${escapeHtml(version)}</p>`,
    script: await copyScript(),
  });
}
