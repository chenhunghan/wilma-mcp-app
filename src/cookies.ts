/**
 * The pages' cookies. On Cloudflare they're Secure, and the __Host- name makes
 * browsers keep them to this server. The owner's own computer has no HTTPS,
 * and Safari drops a Secure cookie from http://127.0.0.1.
 */
import type { Env } from "./env.js";

const nameOf = (env: Env, name: string) => (env.LOCAL ? name : `__Host-${name}`);

export function setCookie(env: Env, name: string, value: string, maxAge: number): string {
  return `${nameOf(env, name)}=${value}; Path=/; ${env.LOCAL ? "" : "Secure; "}HttpOnly; SameSite=Strict; Max-Age=${maxAge}`;
}

export function readCookie(request: Request, env: Env, name: string): string | null {
  return cookies(request).find(([k]) => k === nameOf(env, name))?.[1] ?? null;
}

/** How many cookies with this start of a name came. */
export function countCookies(request: Request, env: Env, prefix: string): number {
  return cookies(request).filter(([k]) => k.startsWith(nameOf(env, prefix))).length;
}

function cookies(request: Request): [string, string][] {
  return (request.headers.get("Cookie") ?? "").split(";").map((part) => {
    const [k, ...v] = part.trim().split("=");
    return [k, v.join("=")];
  });
}
