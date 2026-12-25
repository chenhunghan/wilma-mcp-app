/**
 * Two-step verification codes from an authenticator setup key (RFC 6238:
 * HMAC-SHA1, 6 digits, 30 seconds), with WebCrypto. The same codes as
 * wilma-cli's totp.ts and any authenticator app.
 */

/** How long one code lasts */
export const CODE_MS = 30_000;
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** The setup key's bytes; null when it isn't base32. Spaces, dashes and case are ignored. */
export function decodeSetupKey(key: string): Uint8Array | null {
  const clean = key.toUpperCase().replace(/[\s-]/g, "").replace(/=+$/, "");
  if (!clean || /[^A-Z2-7]/.test(clean)) return null;
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    value = (value << 5) | BASE32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return out.length >= 10 ? Uint8Array.from(out) : null;
}

export async function totpCode(key: string, timeMs: number = Date.now()): Promise<string> {
  const secret = decodeSetupKey(key);
  if (!secret) throw new Error("The authenticator setup key isn't valid");
  const counter = Math.floor(timeMs / CODE_MS);
  const msg = new Uint8Array(8);
  new DataView(msg.buffer).setBigUint64(0, BigInt(counter));
  const hmacKey = await crypto.subtle.importKey(
    "raw",
    secret,
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", hmacKey, msg));
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary =
    ((mac[offset]! & 0x7f) << 24) |
    (mac[offset + 1]! << 16) |
    (mac[offset + 2]! << 8) |
    mac[offset + 3]!;
  return String(binary % 1_000_000).padStart(6, "0");
}
