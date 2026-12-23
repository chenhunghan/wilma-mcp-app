/** The page where the owner chooses the PIN; on Cloudflare it's the OWNER_PIN entered when deploying. */
import { escapeHtml, page } from "../html.js";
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
  if (!sameOrigin(request, url.origin)) return form("This form must be sent from this page.");
  const data = await request.formData().catch(() => null);
  const pin = String(data?.get(PIN) ?? "");
  if (pin.length < LIMITS.minPinLength) return form(`Choose at least ${LIMITS.minPinLength} characters.`);
  if (pin !== data?.get("again")) return form("The two PINs differ.");
  // Back to the same sign-in link, which now goes on to Wilma
  const next = url.pathname + url.search;
  if (save(pin)) return new Response(null, { status: 303, headers: { Location: next } });
  return page({
    title: "You already have a PIN",
    status: 409,
    body: `<h1>You already have a PIN</h1><p>It was chosen with an earlier click or in another tab. That one counts, and what you typed now wasn't saved.</p><p><a href="${escapeHtml(next)}">Continue</a></p>`,
  });
}

function form(error?: string): Response {
  const field = (id: string, label: string, focus = "") =>
    `<label for="${id}">${label}</label>
<input id="${id}" name="${id}" class="pin" type="password" autocomplete="off" data-1p-ignore data-lpignore="true" minlength="${LIMITS.minPinLength}" required ${focus}>`;
  return page({
    title: "Choose a PIN",
    // The Origin check needs it: with the default, browsers send "null"
    referrerPolicy: "same-origin",
    status: error ? 400 : 200,
    body: `<h1>Choose a PIN</h1><p>wilma-mcp-app runs on this computer and keeps your Wilma login here. It asks for this PIN before anyone opens Settings or changes the login. At least ${LIMITS.minPinLength} characters.</p>
${error ? `<p class="error" role="alert">${error}</p>` : ""}<form method="post">${field(PIN, "New PIN", "autofocus")}
${field("again", "The same PIN again")}
<button type="submit">Save and continue</button></form>`,
  });
}
