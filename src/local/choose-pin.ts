/** The page where the owner chooses the PIN; on Cloudflare it's the OWNER_PIN entered when deploying. */
import { page } from "../html.js";
import { sameOrigin } from "../settings.js";
import { LIMITS } from "../vault.js";

export async function choosePinPage(request: Request, save: (pin: string) => void): Promise<Response> {
  if (request.method !== "POST") return form();
  const url = new URL(request.url);
  if (!sameOrigin(request, url.origin)) return form("This form must be sent from this page.");
  const data = await request.formData().catch(() => null);
  const pin = String(data?.get("new-pin") ?? "");
  if (pin.length < LIMITS.minPinLength) return form(`Choose at least ${LIMITS.minPinLength} characters.`);
  if (pin !== data?.get("again")) return form("The two PINs differ.");
  save(pin);
  // Back to the same sign-in link, which now goes on to Wilma
  return new Response(null, { status: 303, headers: { Location: url.pathname + url.search } });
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
${error ? `<p class="error" role="alert">${error}</p>` : ""}<form method="post">${field("new-pin", "New PIN", "autofocus")}
${field("again", "The same PIN again")}
<button type="submit">Save and continue</button></form>`,
  });
}
