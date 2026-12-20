import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { WilmaVault } from "./vault-do.js";

export interface Env {
  /** Asked when an app connects (Worker secret). */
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
  VAULT: DurableObjectNamespace<WilmaVault>;
  /** The OAuth provider's clients and grants */
  OAUTH_KV: KVNamespace;
  /** Set by OAuthProvider for the default handler */
  OAUTH_PROVIDER: OAuthHelpers;
}

/** The vault: the Wilma login and session, sign-ins in progress, rate limits. */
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

let generatedKey: Promise<string> | undefined;

/**
 * The key that seals the vault: TOKEN_ENCRYPTION_KEY when it's set, else one
 * generated on first use and kept in its own Durable Object ("keyring"), so
 * deploying asks for nothing but the passphrase.
 */
export function encryptionKey(env: Env): Promise<string> {
  const secret = env.TOKEN_ENCRYPTION_KEY?.trim();
  if (secret) return Promise.resolve(secret);
  generatedKey ??= env.VAULT.get(env.VAULT.idFromName("keyring"))
    .generatedKey()
    .catch((err: unknown) => {
      generatedKey = undefined;
      throw err;
    });
  return generatedKey;
}
