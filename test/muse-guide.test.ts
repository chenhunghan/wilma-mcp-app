import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const guide = readFileSync("docs/muse.md", "utf8");

// Muse once filled registration_url with the token address, which fails with
// "Missing required parameters". The guide names Muse's own fields.
describe("docs/muse.md", () => {
  it("gives each Muse connector field its address", () => {
    expect(guide).toContain("`registration_url`: `https://<host>/register`");
    expect(guide).toContain("`authorization_url`: `https://<host>/authorize`");
  });

  it("says the token address is never the registration address", () => {
    expect(guide).toMatch(/`registration_url`[^\n]*never `\/token`/);
  });

  it("asks Muse to check the addresses before opening the sign-in link", () => {
    expect(guide).toContain("Before you open the sign-in link, check");
  });
});
