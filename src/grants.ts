/** Reading the OAuth library's tokens, for refusing disconnected apps (see index.ts). */

/** The grant id in one of the library's tokens, `user:grant:secret`. */
export function grantOf(token: string | null | undefined): string | null {
  const parts = (token ?? "").split(":");
  return parts.length === 3 && parts[1] ? parts[1] : null;
}

/** The refresh token of a token request that uses one; the request's body stays readable. */
export async function refreshTokenOf(request: Request): Promise<string | null> {
  // As the library reads it: the type before any parameters, in any case
  const type = (request.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/x-www-form-urlencoded") return null;
  const body = new URLSearchParams(await request.clone().text());
  return body.get("grant_type") === "refresh_token" ? body.get("refresh_token") : null;
}
