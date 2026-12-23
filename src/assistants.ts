/**
 * Where chat apps send people back to, whole: a host alone would also cover
 * other callbacks there that anyone can set up (a custom GPT's, for one).
 * Whoever owns the address gets the access, whatever the app calls itself.
 */
const KNOWN = new Map([
  ["https://claude.ai/api/mcp/auth_callback", "Claude"],
  ["https://claude.com/api/mcp/auth_callback", "Claude"],
  ["https://chatgpt.com/connector_platform_oauth_redirect", "ChatGPT"],
  ["https://agent.meta.ai/api/hatch/oauth/callback", "Muse"],
]);

/** The assistant that people go back to at this address, if it's one we know. */
export function assistantAt(redirectUri: string): string | undefined {
  return KNOWN.get(redirectUri);
}

/**
 * A registered address that errors may go back to: an assistant's callback we
 * know, whole, as on the consent page, or a loopback address (an app on the
 * user's own computer), as the OAuth library counts them.
 */
export function trustedRedirect(redirectUri: string): boolean {
  if (KNOWN.has(redirectUri)) return true;
  let u: URL;
  try {
    u = new URL(redirectUri);
  } catch {
    return false;
  }
  return /^https?:$/.test(u.protocol) && /^(localhost|127(\.\d+){3}|\[::1\])$/.test(u.hostname);
}
