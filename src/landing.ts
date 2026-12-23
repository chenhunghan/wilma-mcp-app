/**
 * `/`: how to add this server to an assistant, one step at a time. Public: it
 * shows nothing about the login. Each step is its own address, so the back
 * button works.
 */
import { keyBytes } from "./crypto.js";
import { ownerPin, type Env } from "./env.js";
import { LIMITS } from "./vault.js";
import { ask, copyScript, escapeHtml, page, pick } from "./html.js";

export const DISCLAIMER =
  "An independent open-source project, not affiliated with Visma or the official Wilma service. Built on WilmAI (wilm.ai).";

interface Assistant {
  name: string;
  /** What to copy: the server's address, or a prompt with it */
  copies: "address" | "prompt";
  /** Trusted HTML: the names of the assistant's own buttons, as its help pages give them (December 2026) */
  steps?: string[];
  open?: string;
}

const ASSISTANTS: Record<string, Assistant> = {
  chatgpt: {
    name: "ChatGPT",
    copies: "address",
    steps: [
      "Press <b>+</b>, then <b>Add custom MCP server</b>.",
      "Name it Wilma and paste the address.",
      "Press <b>I understand and want to continue</b>, then <b>Create as a plugin</b>.",
    ],
    open: "https://chatgpt.com/plugins",
  },
  claude: {
    name: "Claude",
    copies: "address",
    steps: [
      "Press <b>+ Add</b>, then <b>Add custom connector</b>.",
      "Paste the address and press <b>Continue</b>.",
      "Press <b>Add</b>, then <b>Connect</b>.",
    ],
    open: "https://claude.ai/customize/connectors",
  },
  muse: { name: "Muse", copies: "prompt" },
  other: { name: "your assistant", copies: "address" },
};

export async function landing(request: Request, env: Env, version: string): Promise<Response> {
  const notReady = await missing(env);
  if (notReady) return notReady;
  const { origin, searchParams } = new URL(request.url);
  const key = searchParams.get("for") ?? "";
  const assistant = Object.hasOwn(ASSISTANTS, key) ? ASSISTANTS[key] : undefined;
  if (!assistant) {
    return page({
      title: "Which assistant do you use?",
      body: `<div class="fields">${Object.entries(ASSISTANTS)
        .map(([id, a]) => pick(id === "other" ? "Another one" : a.name, undefined, { href: `/?for=${id}` }))
        .join("")}</div>
<div class="end"><a class="quiet" href="/settings">Settings</a>${ask("Who made this?", `${DISCLAIMER} Version ${escapeHtml(version)}.`)}</div>`,
    });
  }
  const prompt = `Install wilma-mcp-app. My Worker is ${origin}. Follow ${origin}/muse.md for the setup.`;
  const copied = escapeHtml(assistant.copies === "prompt" ? prompt : `${origin}/mcp`);
  if (searchParams.get("then") !== "add") {
    return page({
      title: assistant.copies === "prompt" ? "Copy this message" : "Copy your address",
      body: `<p>${escapeHtml(assistant.name)} needs it next.</p><p class="say">${copied}</p>
<div class="end"><a class="go" href="/?for=${key}&amp;then=add" data-copy="${copied}">Copy</a></div>`,
      script: await copyScript(),
    });
  }
  const again = `<a class="quiet" href="/?for=${key}">Copy it again</a>`;
  return page({
    title: assistant.steps ? `Add it in ${assistant.name}` : `Paste it in ${assistant.name}`,
    body: assistant.steps
      ? `<ol>${assistant.steps.map((s) => `<li>${s}</li>`).join("")}</ol>
<div class="end"><a class="go" href="${assistant.open}" target="_blank" rel="noopener">Open ${assistant.name}</a>${again}</div>`
      : `<p>${assistant.copies === "prompt" ? "Send it as a message. Muse does the rest." : "Look for “Add a connector” in its settings."}</p><div class="end">${again}</div>`,
  });
}

/** What the person who deployed this still has to do before anyone can connect. */
async function missing(env: Env): Promise<Response | null> {
  const secrets = `In <a href="https://dash.cloudflare.com" target="_blank" rel="noopener">Cloudflare</a>, open this Worker.</li><li>Go to <b>Settings</b>, then <b>Variables and Secrets</b>.`;
  const pin = ownerPin(env);
  if (!pin || pin.length < LIMITS.minPinLength) {
    return page({
      title: pin ? "Your PIN is too short" : "Choose a PIN first",
      body: `<ol><li>${secrets}</li><li>${pin ? "Change" : "Add"} the secret <b>OWNER_PIN</b>: a PIN only you know, at least ${LIMITS.minPinLength} characters.</li></ol>
<div class="end"><a class="go" href="/">I've done it</a></div>`,
    });
  }
  const key = env.TOKEN_ENCRYPTION_KEY?.trim();
  const badKey =
    !!key &&
    (await keyBytes(key).then(
      () => false,
      () => true,
    ));
  return badKey
    ? page({
        title: "The encryption key is too short",
        body: `<ol><li>${secrets}</li><li>Delete <b>TOKEN_ENCRYPTION_KEY</b>, and this server makes its own key. Or set 64 hex characters.</li></ol>
<div class="end"><a class="go" href="/">I've done it</a></div>`,
      })
    : null;
}
