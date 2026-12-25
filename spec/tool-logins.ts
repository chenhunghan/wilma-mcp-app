// Tool calls and the saved login (src/wilma.ts withAccess and toolAccount,
// src/vault.ts loginWithVersion and claimToolLogin). Login 1's password is
// refused by Wilma; the owner may save login 2 at any moment. Each call reads
// the login and its version, checks the rejected flag, logs in on its turn,
// and flags its version when Wilma refuses. A turn lasts 30 s: a Wilma login
// stalled past that lets one more call try, so a refused password is tried
// once per turn, and never after the flag is written. A refusal can also come
// from the read that confirms a send (src/writes.ts sendOnce): it reaches
// withAccess wrapped, and is flagged the same way. When someone logs out of
// Wilma while a call runs, the call ends with an error of the same class,
// which isn't a refusal (loginRefused). A client that has logged in before
// keeps the password and takes no turn (README.md, accepted): c3 comes to one
// that has login 1's. Two-step codes are in two-step-codes.ts. Race tests:
// "the saved login and its version", "tool logins", "a login refused while a
// send is confirmed", "a logout from Wilma while a tool call runs"; and
// e2e/session.e2e.ts "doesn't get a refused password tried again".
const BROKEN_TWO_READS = false;  // login and version read in two steps
const BROKEN_NO_TURNS = false;   // every call logs in, no claimToolLogin
const BROKEN_ONE_TURN = false;   // one turn record for all versions: a newer login's turn frees an older one's
const BROKEN_NO_REJECT_RECHECK = false; // claimToolLogin doesn't look at the rejected flag
const BROKEN_SWALLOW_WRAPPED = false; // a refusal while confirming a send is answered by the tool, never reaching withAccess
const BROKEN_GIVEN_UP_ENDS = false; // a call that the assistant gives up ends at once, its refusal not flagged
const BROKEN_LOGOUT_IS_REFUSAL = false; // the error of a call whose client was logged out is flagged too
type Call = "c1" | "c2" | "c3";
let loginId = 1; let version = 1; let rejected = 0; let saved = false;
let gotLogin = { c1: 0, c2: 0, c3: 0 }; let gotVersion = { c1: 0, c2: 0, c3: 0 };
let pc = { c1: 0, c2: 0, c3: 0 }; // 0 reading, 2 may log in, 3 refused by Wilma, 4 done
let turns = { v1: false, v2: false }; // each version's login turn (it outlasts a login)
let refusedAttempts = 0; let expiries = 0; let triedAfterFlag = false; // of the logins that take a turn
let refusedWithoutTurn = false;
let wrapped = { c1: false, c2: false, c3: false }; // the refusal came from a send's confirming read
let refusalUnrecorded = false; // a refused call ended without its refusal flagged
export const ownerSavesLogin = () => { if (saved) return; loginId = 2; version += 1; saved = true; };
export const readBoth = (c: Call) => {
  if (BROKEN_TWO_READS || gotLogin[c] !== 0) return;
  gotLogin = { ...gotLogin, [c]: loginId }; gotVersion = { ...gotVersion, [c]: version };
};
export const readLogin = (c: Call) => { if (!BROKEN_TWO_READS || gotLogin[c] !== 0) return; gotLogin = { ...gotLogin, [c]: loginId }; };
export const readVersion = (c: Call) => { if (!BROKEN_TWO_READS || gotVersion[c] !== 0) return; gotVersion = { ...gotVersion, [c]: version }; };
export const checkRejected = (c: Call) => {
  if (pc[c] !== 0 || gotLogin[c] === 0 || gotVersion[c] === 0) return;
  pc = { ...pc, [c]: rejected === gotVersion[c] ? 4 : 2 };
};
export const logIn = (c: Call) => {
  if (pc[c] !== 2) return;
  if (c === "c3" && gotLogin[c] === 1) { refusedWithoutTurn = true; pc = { ...pc, [c]: 3 }; return; }
  if (!BROKEN_NO_TURNS) {
    const v = gotVersion[c] === 1 ? "v1" : "v2";
    if ((!BROKEN_NO_REJECT_RECHECK && rejected === gotVersion[c]) || turns[v]) { pc = { ...pc, [c]: 4 }; return; }
    turns = BROKEN_ONE_TURN ? { v1: v === "v1", v2: v === "v2" } : { ...turns, [v]: true };
  }
  if (gotLogin[c] === 1) refusedAttempts += 1;
  if (gotLogin[c] === 1 && rejected === 1) triedAfterFlag = true;
  pc = { ...pc, [c]: gotLogin[c] === 1 ? 3 : 4 };
};
export const refusedWhileConfirming = (c: Call) => { if (pc[c] !== 3 || wrapped[c]) return; wrapped = { ...wrapped, [c]: true }; };
export const flag = (c: Call) => {
  if (pc[c] !== 3 || (BROKEN_SWALLOW_WRAPPED && wrapped[c])) return;
  rejected = gotVersion[c]; pc = { ...pc, [c]: 4 };
};
export const toolAnswersWrapped = (c: Call) => {
  if (!BROKEN_SWALLOW_WRAPPED || pc[c] !== 3 || !wrapped[c]) return;
  if (rejected !== gotVersion[c]) refusalUnrecorded = true;
  pc = { ...pc, [c]: 4 };
};
export const givenUp = (c: Call) => { // else it goes on, and flags it (src/server.ts createServer, `finish`)
  if (!BROKEN_GIVEN_UP_ENDS || pc[c] !== 3) return;
  if (rejected !== gotVersion[c]) refusalUnrecorded = true;
  pc = { ...pc, [c]: 4 };
};
export const loggedOutMeanwhile = (c: Call) => { // the call was reading Wilma with the shared client
  if (pc[c] !== 2) return;
  if (BROKEN_LOGOUT_IS_REFUSAL) rejected = gotVersion[c];
  pc = { ...pc, [c]: 4 };
};
export const turnExpires = () => {
  if (expiries >= 1 || !(turns.v1 || turns.v2)) return;
  expiries += 1; turns = { v1: false, v2: false };
};
export const newLoginNeverFlagged = () => !(saved && rejected === version);
export const refusedPasswordTriedOncePerTurn = () => refusedAttempts <= 1 + expiries;
export const neverTriedAfterTheFlag = () => !triedAfterFlag;
export const everyRefusalRecorded = () => !refusalUnrecorded;
export const flaggedOnlyWhenRefused = () => rejected === 0 || refusedAttempts > 0 || refusedWithoutTurn;
