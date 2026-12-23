/**
 * `/authorize`, on Cloudflare only: who's asking to connect, then the sign-in
 * steps (signin.ts). On the owner's own computer there's no OAuth, so nothing
 * src/local uses may import this.
 */
import { AuthorizationError, type AuthRequest } from "@cloudflare/workers-oauth-provider";
import { assistantAt, trustedRedirect } from "./assistants.js";
import { pinIsDigits, type Env } from "./env.js";
import { page } from "./html.js";
import { continueSignIn, errorPage, limitStarts, startSignIn } from "./signin.js";

export async function handleAuthorize(request: Request, env: Env): Promise<Response> {
  if (request.method === "POST") return continueSignIn(request, env);
  // Before parsing: a client metadata URL makes the provider fetch it
  const limited = await limitStarts(request, env);
  if (limited) return limited;
  let authRequest: AuthRequest;
  try {
    authRequest = await env.OAUTH_PROVIDER.parseAuthRequest(request);
  } catch (err) {
    // Errors go back to a chat app we know or to the user's own computer; any
    // other registered address would make this server an open redirect
    if (err instanceof AuthorizationError && err.redirectTo && trustedRedirect(err.redirectUri ?? "")) {
      return Response.redirect(err.redirectTo, 302);
    }
    return errorPage("Something is missing", "Go back to your assistant and connect again.", 400);
  }
  const consent = await env.OAUTH_PROVIDER.describeConsent(authRequest);
  return startSignIn(env, {
    kind: "authorize",
    authRequest,
    client: {
      // A registered client's name is whatever it said: only a CIMD domain is verified
      name: consent.clientDomain ?? consent.clientName,
      host: consent.redirectHost,
      assistant: assistantAt(authRequest.redirectUri),
      ownComputer: consent.redirectIsLoopback,
    },
    stage: "pin",
    pinDigits: pinIsDigits(env),
  });
}

/** "No" on the connect page: a link, so it changes nothing. The sign-in runs out by itself, and needs the PIN. */
export function declined(): Response {
  return page({ title: "OK, nothing was connected", body: `<p>You can close this page.</p>` });
}
