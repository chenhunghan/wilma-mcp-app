import { describe, expect, it } from "vitest";
import { decodeSetupKey, totpCode } from "../src/totp.js";

// RFC 6238 appendix B, SHA-1 secret "12345678901234567890" (base32 below), last 6 of the 8 digits
const RFC_KEY = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

describe("totpCode", () => {
  it.each([
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
  ])("matches the RFC 6238 vector at T=%i", async (seconds, code) => {
    expect(await totpCode(RFC_KEY, seconds * 1000)).toBe(code);
  });

  it("ignores spaces, dashes and case in the setup key", async () => {
    const spaced = "gezd gnbv-gy3t qojq gezd gnbv gy3t qojq";
    expect(await totpCode(spaced, 59_000)).toBe("287082");
  });

  it("refuses keys that aren't base32 or are too short", () => {
    expect(decodeSetupKey("123456")).toBeNull();
    expect(decodeSetupKey("not base32!")).toBeNull();
    expect(decodeSetupKey("GEZDGNBV")).toBeNull();
  });
});
