import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { WilmaVault } from "./vault-do.js";

export interface Env {
  /** The owner's PIN, asked for before an app is connected */
  OWNER_PIN?: string;
  /** The PIN's earlier name, still read when OWNER_PIN isn't set */
  OWNER_PASSPHRASE?: string;
  /**
   * Optional: seals the Wilma login at rest (`openssl rand -hex 32`, Worker
   * secret). Without it the Worker generates a key once and keeps it (keyring).
   */
  TOKEN_ENCRYPTION_KEY?: string;
  /**
   * Cloudflare data centers Wilma may answer through, comma-separated (default
   * "HEL"). Empty turns the check off (local development).
   */
  WILMA_ALLOWED_COLOS?: string;
  /** Set by the build while the copy lacks its update workflow: "owner/repo#branch" or "unknown" */
  UPDATES_OFF?: string;
  VAULT: DurableObjectNamespace<WilmaVault>;
  /** The OAuth provider's clients and grants */
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  /** Never set on Cloudflare: the server runs on the owner's own computer (src/local) */
  LOCAL?: OwnComputer;
}

/**
 * What differs on the owner's own computer: no HTTPS, OAuth or Cloudflare
 * dashboard, and nothing between fetch() and the home network.
 */
export interface OwnComputer {
  /** The command that forgets everything, for when the PIN is lost */
  reset: string;
  /** Fetches from public addresses only, as Cloudflare's `global_fetch_strictly_public` makes fetch() do */
  fetchPublic: (url: URL) => Promise<Response>;
}

export function ownerPin(env: Env): string | undefined {
  return env.OWNER_PIN || env.OWNER_PASSPHRASE || undefined;
}

/** A PIN of digits only gets a number pad on phones. */
export function pinIsDigits(env: Env): boolean {
  return /^\d+$/.test(ownerPin(env) ?? "");
}

export function vaultOf(env: Env) {
  return env.VAULT.get(env.VAULT.idFromName("owner"));
}

export type VaultStub = ReturnType<typeof vaultOf>;

/** WILMA_ALLOWED_COLOS as a set; unset means Helsinki only. */
export function allowedColos(env: Env): Set<string> {
  const raw = env.WILMA_ALLOWED_COLOS ?? "HEL";
  return new Set(
    raw
      .split(",")
      .map((c) => c.trim().toUpperCase())
      .filter(Boolean),
  );
}

let generatedKey: string | undefined;

/**
 * The key that seals the vault: TOKEN_ENCRYPTION_KEY when it's set, else one
 * generated on first use and kept in its own Durable Object ("keyring"), so
 * deploying asks for nothing but the PIN. The value is kept here, never the
 * promise: Cloudflare may end the request that made it (a closed tab), and then
 * it never settles for the others either.
 */
export async function encryptionKey(env: Env): Promise<string> {
  const secret = env.TOKEN_ENCRYPTION_KEY?.trim();
  if (secret) return secret;
  return (generatedKey ??= await env.VAULT.get(env.VAULT.idFromName("keyring")).generatedKey());
}
