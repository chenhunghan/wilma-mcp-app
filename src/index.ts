/**
 * wilma-mcp-app: WilmAI as a self-hosted Cloudflare Worker (remote MCP server).
 * `/mcp` (Streamable HTTP) sits behind OAuth (workers-oauth-provider: dynamic
 * client registration, client metadata documents, PKCE); `/authorize` asks for
 * the owner's PIN and the Wilma login. `/` is the setup page,
 * `/signin` a one-time Wilma sign-in page, `/settings` the owner's page. Never logs requests, tool
 * arguments or results (only a reason code when a sign-in page refuses a step).
 */
import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "@modelcontextprotocol/server";
import pkg from "../package.json" with { type: "json" };
import { declined, handleAuthorize } from "./authorize.js";
import { vaultOf, type Env } from "./env.js";
import { grantOf, refreshTokenOf } from "./grants.js";
import { landing } from "./landing.js";
import { clientKey } from "./signin.js";
import { site } from "./site.js";
import museGuide from "../docs/muse.md";
import updateWorkflow from "../docs/update-wilma-mcp-app.yml";
import { createServer } from "./server.js";
import { handleUpdates, updatesLink } from "./updates.js";

export { WilmaVault } from "./vault-do.js";

/** Grants live while they're used: each refresh extends them by this much. */
const GRANT_IDLE_TTL = 60 * 86_400;

/**
 * Client registrations each write to KV (free plan: 1,000 writes a day, which
 * token refreshes need too). A person connects a few apps; a script could
 * use up the day's writes. The shared bucket is hourly, so filling it keeps
 * the owner from adding an app for an hour at most.
 */
const REGISTRATIONS = {
  perIp: { limit: 5, windowMs: 3_600_000 },
  all: { limit: 10, windowMs: 3_600_000 },
};

/** The SDK's default logger writes warnings about requests to the console */
const QUIET = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };

async function limitRegistration(request: Request, env: Env): Promise<Response | null> {
  const vault = vaultOf(env);
  const key = await clientKey(request);
  // Per-address bucket before the global one, so a refused address doesn't use up everyone's daily total
  for (const [bucket, { limit, windowMs }] of [
    [`register:${key}`, REGISTRATIONS.perIp],
    ["register", REGISTRATIONS.all],
  ] as const) {
    const r = await vault.rateLimit(bucket, limit, windowMs);
    if (!r.ok) {
      return Response.json(
        { error: "too_many_requests", error_description: "Too many client registrations" },
        { status: 429, headers: { "Retry-After": String(Math.ceil(r.retryAfterMs / 1000)) } },
      );
    }
  }
  return null;
}

function refused(): Response {
  return Response.json(
    { error: "invalid_token", error_description: "This app was disconnected" },
    { status: 401, headers: { "WWW-Authenticate": 'Bearer error="invalid_token"' } },
  );
}

/**
 * Disconnected apps (Settings): their grant ids are refused here and at
 * /token, even if a token refresh that raced the revoke wrote the grant
 * back into the library's store.
 */
async function revokedGrant(env: Env, grant: string | null, ctx: ExecutionContext): Promise<boolean> {
  if (!grant || !(await vaultOf(env).grantRevoked(grant))) return false;
  // The library's helpers are on env only inside its handlers, not before it in /token
  const helpers = env.OAUTH_PROVIDER as Env["OAUTH_PROVIDER"] | undefined;
  if (helpers) ctx.waitUntil(helpers.revokeGrant(grant, "owner").catch(() => undefined));
  return true;
}

const mcp: ExportedHandler<Env> & { fetch: NonNullable<ExportedHandler<Env>["fetch"]> } = {
  async fetch(request, env, ctx) {
    const token = (ctx as ExecutionContext & { auth?: { token?: string } }).auth?.token;
    if (await revokedGrant(env, grantOf(token), ctx)) return refused();
    const origin = new URL(request.url).origin;
    const link = await updatesLink(env, origin);
    return createMcpHandler(() => createServer(pkg.version, env, origin, link, (work) => ctx.waitUntil(work)), { logger: QUIET }).fetch(request);
  },
};

/** Connecting an app, the setup page and updates, then the owner's pages. */
const pages: ExportedHandler<Env> = {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === "/authorize") return handleAuthorize(request, env);
    if (pathname === "/no" && request.method === "GET") return declined();
    if (pathname === "/" && request.method === "GET") return landing(request, env, pkg.version);
    if (pathname === "/muse.md" && request.method === "GET") {
      const host = new URL(request.url).host;
      return new Response(museGuide.replaceAll("<host>", host), {
        headers: { "Content-Type": "text/markdown; charset=utf-8", "Cache-Control": "no-store" },
      });
    }
    if (pathname.startsWith("/updates/") && request.method === "GET") return handleUpdates(request, env, updateWorkflow);
    return site(request, env, { after: (work) => ctx.waitUntil(work) });
  },
};

/** `npm run dev`: the only place without HTTPS */
const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Tokens are bound to the URL clients connect to, which is the deployer's
 * own (*.workers.dev or a custom domain): one provider per origin.
 */
const providers = new Map<string, OAuthProvider<Env>>();

function providerFor(origin: string): OAuthProvider<Env> {
  let provider = providers.get(origin);
  if (!provider) {
    provider = new OAuthProvider<Env>({
      apiRoute: "/mcp",
      apiHandler: mcp,
      defaultHandler: pages,
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/token",
      clientRegistrationEndpoint: "/register",
      clientIdMetadataDocumentEnabled: true,
      // A kept copy is a KV write per document URL, which anyone can vary
      clientIdMetadataDocumentFallback: false,
      resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin] },
      refreshTokenTTL: GRANT_IDLE_TTL,
      refreshTokenIdleTTL: GRANT_IDLE_TTL,
    });
    if (providers.size > 8) providers.clear();
    providers.set(origin, provider);
  }
  return provider;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // workers.dev answers plain HTTP too, which would carry the PIN and the Wilma password readable
    if (url.protocol === "http:" && !LOCAL.has(url.hostname)) {
      url.protocol = "https:";
      return Response.redirect(url.href, 308);
    }
    if (url.pathname === "/register" && request.method === "POST") {
      const limited = await limitRegistration(request, env);
      if (limited) return limited;
    }
    if (url.pathname === "/token" && request.method === "POST") {
      const grant = grantOf(await refreshTokenOf(request));
      if (await revokedGrant(env, grant, ctx)) {
        return Response.json({ error: "invalid_grant", error_description: "This app was disconnected" }, { status: 400 });
      }
    }
    return providerFor(url.origin).fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
