/** The OAuth client side the tests need: registration, PKCE, the code exchange, an MCP call. */
import { createHash, randomBytes } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

export async function registerClient(worker: URL, redirectUri: string): Promise<string> {
  const res = await fetch(new URL("/register", worker), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "E2E chat app", redirect_uris: [redirectUri], token_endpoint_auth_method: "none" }),
  });
  if (res.status !== 201) throw new Error(`/register answered ${res.status}: ${await res.text()}`);
  return ((await res.json()) as { client_id: string }).client_id;
}

export interface Authorization {
  url: URL;
  state: string;
  verifier: string;
}

export function authorizeUrl(worker: URL, clientId: string, redirectUri: string): Authorization {
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(12).toString("base64url");
  const url = new URL("/authorize", worker);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();
  return { url, state, verifier };
}

export async function exchangeCode(
  worker: URL,
  clientId: string,
  redirectUri: string,
  code: string,
  verifier: string,
): Promise<{ access_token: string; token_type: string; refresh_token?: string }> {
  const res = await fetch(new URL("/token", worker), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: verifier,
    }),
  });
  if (res.status !== 200) throw new Error(`/token answered ${res.status}: ${await res.text()}`);
  return (await res.json()) as { access_token: string; token_type: string; refresh_token?: string };
}

/** An assistant connected over /mcp with the access token, in the newest protocol both know, or in the old one */
export async function connectClient(worker: URL, accessToken: string, mode: "auto" | "legacy" = "auto"): Promise<Client> {
  const client = new Client({ name: "e2e", version: "1" }, { versionNegotiation: { mode } });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/mcp", worker), {
      requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
    }),
  );
  return client;
}

/** One tool call; the text of its answer */
export async function callTool(worker: URL, accessToken: string, name: string): Promise<string> {
  const client = await connectClient(worker, accessToken);
  try {
    const result = await client.callTool({ name, arguments: {} });
    return (result.content as { type: string; text?: string }[]).map((c) => c.text ?? "").join("\n");
  } finally {
    await client.close();
  }
}
