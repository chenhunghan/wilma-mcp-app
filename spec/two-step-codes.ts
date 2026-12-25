// Logins of tool calls with the saved authenticator setup key (src/wilma.ts
// mfaFor, src/vault.ts claimCode). A code lasts 30 seconds (a period here), and
// Wilma takes each once. The vault gives each to one login; a login that gets
// none waits for the next one, and ends when that's gone too. When a code is
// refused, the library asks for another, and a second login follows one with
// two refusals; after that login's two, the server stops using the saved login.
// A call waits once: when a slow Wilma has refused the next code as well, it
// ends.
// Calls c1 and c2 come to one place, where c2 shares c1's login while it's
// under way; c3 is elsewhere. c1's login holds the password's turn
// (tool-logins.ts). Someone may use one code in the browser. Assumed: a code
// that was waited for is sent, and refused, before a person can type it. Race
// tests: "two-step codes from the saved setup key".
const BROKEN_NEVER_WAITS = false;        // a login gets the current code, given before or not
const BROKEN_WAITS_AGAIN = false;        // a login after one whose awaited code was refused waits too, instead of sending it again
const BROKEN_WAITS_AFTER_SLOW = false;   // and so does one whose next code was refused too, by a slow Wilma
const BROKEN_AWAITED_FOR_ALL = false;    // and so does a later call's login, which can't know that it was refused
const BROKEN_TURN_RUNS_OUT = false;      // the turn isn't made to last for the wait
const BROKEN_WAIT_OUTLIVES_CALL = false; // a wait isn't ended with the call that the assistant gives up
type Call = "c1" | "c2" | "c3";
type At = "away" | "asks" | "sends" | "waits" | "shares" | "in" | "stopped" | "key refused";
const LAST = 4;
let key: "?" | "right" | "wrong" = "?"; // the saved one
let period = 1; let given = 0; let used = 0; // the newest code there is, the newest the vault gave, the newest Wilma took
let at: { c1: At; c2: At; c3: At } = { c1: "away", c2: "away", c3: "away" };
let code = { c1: 0, c2: 0, c3: 0 }; let awaited = { c1: 0, c2: 0, c3: 0 }; // the code each got, and the one it waited for
let since = { c1: 0, c2: 0, c3: 0 }; let waits = { c1: 0, c2: 0, c3: 0 };  // when it began to wait, and how often it has
let refusals = { c1: 0, c2: 0, c3: 0 };
let turnUntil = 0; let typed = false; let lost = false; let stuck = false;
const over = (c: Call): boolean => at[c] === "in" || at[c] === "stopped" || at[c] === "key refused";
const wakes = (c: Call): boolean => at[c] === "waits" && since[c] < period;
const fresh = (c: Call): boolean => wakes(c) || (!over(c) && awaited[c] === period);
const go = (c: Call, to: At) => { at = { ...at, [c]: to }; };
const send = (c: Call) => { given = period; code = { ...code, [c]: period }; go(c, "sends"); if (c === "c1" && turnUntil < period) turnUntil = period; };
export const keyIs = (k: "right" | "wrong") => { if (key === "?") key = k; };
export const nextPeriod = () => { if (key === "?" || period >= LAST || wakes("c1") || wakes("c2") || wakes("c3")) return; period += 1; };
export const typedInBrowser = () => { if (typed || key !== "right" || used >= period || fresh("c1") || fresh("c2") || fresh("c3")) return; typed = true; used = period; };
export const comes = (c: Call) => {
  if (key === "?" || at[c] !== "away" || (c === "c2" && at.c1 === "away")) return;
  if (at.c1 === "key refused" || at.c3 === "key refused") { go(c, "stopped"); return; }
  if (c === "c2" && (stuck || !over("c1"))) { go(c, "shares"); return; }
  if (c === "c1") turnUntil = period;
  go(c, "asks");
};
export const asks = (c: Call) => {
  if (at[c] !== "asks") return;
  const again = !BROKEN_WAITS_AGAIN && (awaited[c] === period || (BROKEN_AWAITED_FOR_ALL && c === "c2" && awaited.c1 === period));
  if (given < period || again || BROKEN_NEVER_WAITS) { send(c); return; }
  const slow = awaited[c] > 0 && awaited[c] < period;
  if (slow && !BROKEN_WAITS_AFTER_SLOW) { go(c, "stopped"); return; }
  if (c === "c1" && !BROKEN_TURN_RUNS_OUT) turnUntil = period + 1;
  since = { ...since, [c]: period }; waits = { ...waits, [c]: waits[c] + 1 }; go(c, "waits");
};
export const waited = (c: Call) => {
  if (at[c] !== "waits" || since[c] >= period) return;
  if (given >= period) { go(c, "stopped"); return; }
  awaited = { ...awaited, [c]: period }; send(c);
};
export const wilmaAnswers = (c: Call) => {
  if (at[c] !== "sends") return;
  if (key === "right" && used < code[c]) { used = code[c]; go(c, "in"); return; }
  refusals = { ...refusals, [c]: refusals[c] + 1 };
  go(c, refusals[c] >= 4 ? "key refused" : "asks");
};
export const answerIsLost = (c: Call) => { // Wilma took the code; a lost connection ends the call
  if (lost || at[c] !== "sends" || key !== "right" || used >= code[c]) return;
  lost = true; used = code[c]; go(c, "stopped");
};
export const givesUp = (c: Call) => { if (at[c] !== "waits") return; go(c, "stopped"); if (BROKEN_WAIT_OUTLIVES_CALL && c === "c1") stuck = true; };
export const sharedLoginEnds = () => { if (at.c2 === "shares" && over("c1") && !stuck) go("c2", at.c1); };
export const rightKeyIsKept = () => key !== "right" || (at.c1 !== "key refused" && at.c2 !== "key refused" && at.c3 !== "key refused");
export const oneWaitInACall = () => waits.c1 <= 1 && waits.c2 <= 1 && waits.c3 <= 1;
export const turnLastsForTheWait = () => at.c1 !== "waits" || period <= turnUntil;
export const sharedLoginIsNeverStuck = () => !(stuck && at.c2 === "shares");
