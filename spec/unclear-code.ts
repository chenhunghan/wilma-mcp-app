// Tool logins with a saved setup key while Wilma answers the two-step code with
// neither yes nor no, such as a rate limit's web page, or the password with 429 (src/transport.ts
// LoginUnclearError, src/wilma.ts withAccess and toolAccount, src/vault.ts
// pauseToolLogins and claimToolLogin). The login is kept, and tried again only
// after a pause. The client that tried has the password by then and takes no
// turn, so it's dropped: a new one has to ask. The server runs in two places
// here, and both clients may have the password from before (README.md,
// accepted): each can then try once besides the turns. Tests: test/races.test.ts
// "keeps the login after an unclear answer".
const BROKEN_NO_PAUSE = false;     // the next call logs in again
const BROKEN_KEEPS_CLIENT = false; // the client that has the password stays
const BROKEN_GIVES_UP = false;     // the unclear answer counts as Wilma refusing the login
const PAUSE = 2; const LAST = 4;   // in the clock's steps
type Place = "p1" | "p2";
let now = 0; let pausedUntil = 0; let rejected = false; let warm = { p1: true, p2: true };
let trying = { p1: false, p2: false }; let calls = 0;
let tries = 0; let withoutTurn = { p1: 0, p2: 0 }; // the logins that took a turn, and those that didn't
export const timePasses = () => { if (now >= LAST || trying.p1 || trying.p2) return; now += 1; };
export const calling = (p: Place) => {
  if (calls >= 6 || trying[p] || rejected) return;
  calls += 1;
  if (warm[p]) withoutTurn = { ...withoutTurn, [p]: withoutTurn[p] + 1 };
  else { if (now < pausedUntil || trying.p1 || trying.p2) return; tries += 1; }
  trying = { ...trying, [p]: true };
};
export const unclearAnswer = (p: Place) => {
  if (!trying[p]) return;
  trying = { ...trying, [p]: false };
  if (BROKEN_GIVES_UP) { rejected = true; return; }
  if (!BROKEN_NO_PAUSE) pausedUntil = now + PAUSE;
  warm = { ...warm, [p]: BROKEN_KEEPS_CLIENT };
};
export const triedOncePerPause = () => tries <= 1 + Math.floor(now / PAUSE);
export const onceWithoutATurn = () => withoutTurn.p1 <= 1 && withoutTurn.p2 <= 1;
export const loginIsKept = () => !rejected;
