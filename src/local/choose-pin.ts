/** The page where the owner chooses the PIN; on Cloudflare it's the OWNER_PIN entered when deploying. */
import { escapeHtml, field, page, whose } from "../html.js";
import { sameOrigin } from "../settings.js";
import { LIMITS } from "../vault.js";

/** The field that tells this form from the steps of a Wilma login */
const PIN = "new-pin";

export async function isPinForm(request: Request): Promise<boolean> {
  return request.method === "POST" && !!(await request.clone().formData().catch(() => null))?.has(PIN);
}

/** `save` answers false when there is a PIN already: another tab or an earlier click chose it. */
export async function choosePinPage(request: Request, save: (pin: string) => boolean): Promise<Response> {
  if (request.method !== "POST") return form();
  const url = new URL(request.url);
  if (!sameOrigin(request, url.origin)) return form("Something went wrong. Try again.");
  const data = await request.formData().catch(() => null);
  const pin = String(data?.get(PIN) ?? "");
  if (pin.length < LIMITS.minPinLength) return form(`That's too short. Use at least ${LIMITS.minPinLength} characters.`);
  if (pin !== data?.get("again")) return form("Those two weren't the same. Try again.");
  // Back to the same sign-in link, which now goes on to Wilma
  const next = url.pathname + url.search;
  if (save(pin)) return new Response(null, { status: 303, headers: { Location: next } });
  return page({
    title: "You already have a PIN",
    status: 409,
    body: `<p>You chose it with an earlier click or in another tab. What you typed now wasn't saved.</p>
<div class="end"><a class="go" href="${escapeHtml(next)}">Next</a></div>`,
  });
}

function form(error?: string): Response {
  const pin = (name: string, label: string, wrong = false) =>
    field({ name, label, type: "password", autocomplete: "new-password", wrong, attributes: `minlength="${LIMITS.minPinLength}"` });
  return page({
    title: "Choose a PIN",
    // The Origin check needs it: with the default, browsers send "null"
    referrerPolicy: "same-origin",
    error,
    status: error ? 400 : 200,
    body: `<p>It keeps your Wilma login safe on this computer. At least ${LIMITS.minPinLength} characters.</p>
<form method="post">${whose("PIN for Wilma")}<div class="fields">${pin(PIN, "New PIN", error !== undefined)}${pin("again", "The same PIN again")}</div>
<div class="end"><button class="go">Next</button></div></form>`,
  });
}
