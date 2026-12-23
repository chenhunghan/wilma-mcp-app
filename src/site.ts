/** The owner's pages, the same on Cloudflare (index.ts) and on the owner's own computer (src/local). */
import pkg from "../package.json" with { type: "json" };
import type { Env } from "./env.js";
import { handleSettings, type SettingsDeps } from "./settings.js";
import { handleSignInLink } from "./signin.js";

export async function site(request: Request, env: Env, deps?: SettingsDeps): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/signin") return handleSignInLink(request, env);
  if (pathname === "/settings") return handleSettings(request, env, pkg.version, deps);
  return new Response("Not found", { status: 404 });
}
