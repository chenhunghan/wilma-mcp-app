// A one-time sign-in link (src/signin.ts signInStep and attemptLogin,
// src/vault.ts peekLinkNonce, reserveWilmaLogin, saveLoginFor): two clicks on
// one sign-in's page ("a1", "a2") and one on another's ("b"), each logging in to
// Wilma. The page was opened before there was a login, so without the PIN. The
// login is saved in one turn with the link's end, so one saves and the others
// stop. When the owner logs in another way meanwhile (saveLoginNow), the link
// ends too: it must not replace that login, or try its password. A password
// already on its way then still gets its answer. A login over the limit (here 2
// per link, for 5), or one that finds the link used, stops alone: a login made
// before it may still save.
// Race tests: test/races.test.ts "one sign-in link", "a Wilma login over the
// limit", "a double click on a link's Wilma step", "a sign-in link opened before
// the first login".
const BROKEN_SAVES_WITHOUT_LINK = false;       // the save doesn't look at the link
const BROKEN_LINK_OUTLIVES_LOGIN = false;      // a login saved another way leaves the link
const BROKEN_REFUSED_LOGIN_ENDS_ALL = false;   // a login over the limit ends the sign-in and uses up the link
const LIMIT = 2;
type Click = "a1" | "a2" | "b";
let nonce = true; let made = 0; let txA = true; let txB = true;
let pc = { a1: 0, a2: 0, b: 0 }; // 0 opened, 1 loaded, 2 peeked, 3 reserved, 4 accepted by Wilma, 5 saved, 9 stopped
let accepted = false; let saves = 0; let owners = false; let replaced = false; let guessed = false;
const open = (c: Click): boolean => (c === "b" ? txB : txA);
const end = (c: Click) => { if (c === "b") txB = false; else txA = false; };
export const ownerLogsIn = () => { if (owners || saves > 0) return; owners = true; if (!BROKEN_LINK_OUTLIVES_LOGIN) nonce = false; };
export const load = (c: Click) => { if (pc[c] !== 0) return; pc = { ...pc, [c]: open(c) ? 1 : 9 }; };
export const peek = (c: Click) => {
  if (pc[c] !== 1) return;
  if (nonce && owners) guessed = true;
  pc = { ...pc, [c]: nonce ? 2 : 9 };
};
export const reserve = (c: Click) => {
  if (pc[c] !== 2) return;
  if (made >= LIMIT) {
    pc = { ...pc, [c]: 9 };
    if (BROKEN_REFUSED_LOGIN_ENDS_ALL) { end(c); nonce = false; }
    return;
  }
  made += 1; pc = { ...pc, [c]: 3 };
};
export const wilmaAnswers = (c: Click, right: boolean) => {
  if (pc[c] !== 3) return;
  pc = { ...pc, [c]: right ? 4 : 9 };
  if (right) accepted = true;
};
export const save = (c: Click) => {
  if (pc[c] !== 4) return;
  if ((!nonce && !BROKEN_SAVES_WITHOUT_LINK) || !open(c)) { pc = { ...pc, [c]: 9 }; return; }
  end(c); nonce = false; saves += 1;
  if (owners) replaced = true;
  pc = { ...pc, [c]: 5 };
};
const onItsWay = (n: number): boolean => n === 4;
export const oneLinkOneSignIn = () => saves <= 1;
export const acceptedLoginIsSaved = () => !accepted || saves > 0 || owners || onItsWay(pc.a1) || onItsWay(pc.a2) || onItsWay(pc.b);
export const ownersLoginStays = () => !replaced;
export const ownersPasswordIsNotTried = () => !guessed;
