// The generated encryption key in the Worker (src/env.ts encryptionKey). The
// requests of one isolate share what it keeps, and Cloudflare ends a request
// whose browser goes away: a load that it began then never settles, and nothing
// that waits for it, a .catch included, ever runs. So the value is kept, not
// the promise. Test: test/vault.test.ts "gets the generated key for one request
// when the request that asked first has ended".
const BROKEN_KEEPS_PROMISE = false; // requests wait for the load of the first one
type R = "r1" | "r2" | "r3"; type At = "away" | "waits" | "has it" | "failed" | "left";
let at: { r1: At; r2: At; r3: At } = { r1: "away", r2: "away", r3: "away" };
let maker: "" | R = ""; let kept = false; let left = 0; // maker: whose load the others wait for
const go = (r: R, to: At) => { at = { ...at, [r]: to }; };
const waiting = (to: At) => { at = { r1: at.r1 === "waits" ? to : at.r1, r2: at.r2 === "waits" ? to : at.r2, r3: at.r3 === "waits" ? to : at.r3 }; };
export const arrives = (r: R) => {
  if (at[r] !== "away") return;
  if (kept) { go(r, "has it"); return; }
  if (BROKEN_KEEPS_PROMISE && maker === "") maker = r;
  go(r, maker !== "" && at[maker] === "left" ? "failed" : "waits");
};
export const loaded = (r: R) => {
  if (at[r] !== "waits" || (maker !== "" && maker !== r)) return;
  kept = true;
  if (maker === "") go(r, "has it"); else waiting("has it");
};
export const browserLeaves = (r: R) => {
  if (at[r] !== "waits" || left >= 2) return;
  left += 1; go(r, "left");
  if (maker === r) waiting("failed");
};
export const nobodyFailsForAnother = () => at.r1 !== "failed" && at.r2 !== "failed" && at.r3 !== "failed";
