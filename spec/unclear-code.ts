// Tool logins with a saved setup key while Wilma answers the two-step code with
// neither yes nor no, such as a rate limit's web page, or the password with 429 (src/transport.ts
// LoginUnclearError, src/wilma.ts withAccess and toolAccount, src/vault.ts
// pauseToolLogins and claimToolLogin). The login is kept, and tried again only
// after a pause: a long one, or a short one when Wilma was away (5xx, a lost
// connection), which never cuts a longer one short. The client that tried has the password by then and takes no
// turn, so it's dropped: a new one has to ask. The server runs in two places
// here, and both clients may have the password from before (README.md,
// accepted): each can then try once besides the turns. Tests: test/races.test.ts
// "keeps the login after an unclear answer".
const BROKEN_NO_PAUSE = false;     // the next call logs in again
const BROKEN_KEEPS_CLIENT = false; // the client that has the password stays
const BROKEN_GIVES_UP = false;     // the unclear answer counts as Wilma refusing the login
const BROKEN_CUTS_SHORT = false;   // a short pause replaces a longer one
const PAUSE = 2; const SHORT = 1; const LAST = 4;   // in the clock's steps
type Place = "p1" | "p2";
let now = 0; let pausedUntil = 0; let rejected = false; let warm = { p1: true, p2: true };
let trying = { p1: false, p2: false }; let calls = 0;
let pausedSince = { long: -9, short: -9 }; let tooSoon = false;
let tries = 0; let withoutTurn = { p1: 0, p2: 0 }; // the logins that took a turn, and those that didn't
export const timePasses = () => { if (now >= LAST || trying.p1 || trying.p2) return; now += 1; };
export const calling = (p: Place) => {
  if (calls >= 6 || trying[p] || rejected) return;
  calls += 1;
  if (warm[p]) withoutTurn = { ...withoutTurn, [p]: withoutTurn[p] + 1 };
  else { if (now < pausedUntil || trying.p1 || trying.p2) return; tries += 1; if (now < pausedSince.long + PAUSE || now < pausedSince.short + SHORT) tooSoon = true; }
  trying = { ...trying, [p]: true };
};
export const unclearAnswer = (p: Place, away: boolean) => {
  if (!trying[p]) return;
  trying = { ...trying, [p]: false };
  if (BROKEN_GIVES_UP) { rejected = true; return; }
  const until = now + (away ? SHORT : PAUSE);
  pausedSince = away ? { ...pausedSince, short: now } : { ...pausedSince, long: now };
  if (!BROKEN_NO_PAUSE && (until > pausedUntil || BROKEN_CUTS_SHORT)) pausedUntil = until;
  warm = { ...warm, [p]: BROKEN_KEEPS_CLIENT };
};
export const noTryInAPause = () => !tooSoon;
export const triedOncePerShortPause = () => tries <= 1 + now;
export const onceWithoutATurn = () => withoutTurn.p1 <= 1 && withoutTurn.p2 <= 1;
export const loginIsKept = () => !rejected;
