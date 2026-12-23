/**
 * An invalid connection request, answered by the real OAuth library: the
 * error goes back only to a callback the sign-in page would call known, or to
 * the person's own computer. Any other registered address gets a page here.
 */
import { expect, test } from "./support/fixtures.js";
import { registerClient } from "./support/oauth.js";

/** Asks for a response type the server doesn't have; where the error is sent, if anywhere. */
async function errorRedirect(worker: URL, redirectUri: string) {
  const url = new URL("/authorize", worker);
  url.search = new URLSearchParams({
    response_type: "token",
    client_id: await registerClient(worker, redirectUri),
    redirect_uri: redirectUri,
    state: "s",
  }).toString();
  const res = await fetch(url, { redirect: "manual" });
  return { status: res.status, location: res.headers.get("Location") };
}

test("an OAuth error is sent to a known callback, not to another address on its path", async ({ worker }) => {
  const known = "https://claude.ai/api/mcp/auth_callback";
  const sent = await errorRedirect(worker, known);
  expect(sent.status).toBe(302);
  expect(sent.location).toMatch(`${known}?error=unsupported_response_type`);

  for (const other of [`${known}?to=x`, "https://chat.example/callback"]) {
    expect(await errorRedirect(worker, other), other).toEqual({ status: 400, location: null });
  }
});

test("an OAuth error is sent to every loopback address the library accepts", async ({ worker }) => {
  for (const local of ["http://127.0.0.2:8765/callback", "https://localhost:8765/callback", "http://[::1]:8765/callback"]) {
    const sent = await errorRedirect(worker, local);
    expect(sent.location, local).toContain(`${local}?error=`);
    expect(sent.status, local).toBe(302);
  }
});
