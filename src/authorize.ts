/**
 * `/authorize`, on Cloudflare only: who's asking to connect, then the sign-in
 * steps (signin.ts). On the owner's own computer there's no OAuth, so nothing
 * src/local uses may import this.
 */
import { AuthorizationError, type AuthRequest } from "@cloudflare/workers-oauth-provider";
import { pinIsDigits, type Env } from "./env.js";
import { continueSignIn, errorPage, limitStarts, startSignIn } from "./signin.js";

/**
 * Where chat apps send people back to, whole: a host alone would also cover
 * other callbacks there that anyone can set up (a custom GPT's, for one).
 * Anything else gets a warning.
 */
const KNOWN_REDIRECTS = [
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
  "https://chatgpt.com/connector_platform_oauth_redirect",
  "https://agent.meta.ai/api/hatch/oauth/callback",
];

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
    return errorPage("This connection request isn't valid. Start again from your chat app.", 400);
  }
  const consent = await env.OAUTH_PROVIDER.describeConsent(authRequest);
  return startSignIn(env, {
    kind: "authorize",
    authRequest,
    client: {
      // A registered client's name is whatever it said: only a CIMD domain is verified
      name: consent.clientDomain ?? consent.clientName,
      verified: consent.clientDomain !== undefined,
      host: consent.redirectHost,
      known: !consent.redirectIsLoopback && KNOWN_REDIRECTS.includes(authRequest.redirectUri),
    },
    stage: "pin",
    pinDigits: pinIsDigits(env),
  });
}

/**
 * A registered address that errors may go back to: a chat app's callback we
 * know, whole, as on the consent page, or a loopback address (an app on the
 * user's own computer), as the OAuth library counts them.
 */
export function trustedRedirect(redirectUri: string): boolean {
  if (KNOWN_REDIRECTS.includes(redirectUri)) return true;
  let u: URL;
  try {
    u = new URL(redirectUri);
  } catch {
    return false;
  }
  return /^https?:$/.test(u.protocol) && /^(localhost|127(\.\d+){3}|\[::1\])$/.test(u.hostname);
}
