// A one-time sign-in link (src/authorize.ts signInStep and attemptLogin,
// src/vault.ts peekLinkNonce, reserveWilmaLogin, consumeLinkNonce,
// saveLoginFor): two clicks on one sign-in's page ("a1", "a2") and one on
// another's ("b"), each logging in to Wilma. The link is used up before the
// login is saved, so one saves and the others stop. A login over the limit
// (here 2 per link, for 5), or one that finds the link used, stops alone: a
// login made before it may still save.
// Race tests: test/races.test.ts "one sign-in link", "a Wilma login over the
// limit", "a double click on a link's Wilma step".
const BROKEN_CONSUME_AFTER_SAVE = false;       // the link used up after saving, its answer ignored
const BROKEN_REFUSED_LOGIN_ENDS_ALL = false;   // a login over the limit ends the sign-in and uses up the link
const BROKEN_LATE_CLICK_ENDS_SIGN_IN = false;  // a click that finds the link used ends the sign-in
const LIMIT = 2;
type Click = "a1" | "a2" | "b";
let nonce = true; let made = 0; let txA = true; let txB = true;
let pc = { a1: 0, a2: 0, b: 0 }; // 0 opened, 1 loaded, 2 peeked, 3 reserved, 4 accepted by Wilma, 5 link used up, 6 saved, 9 stopped
let accepted = false; let saves = 0;
const open = (c: Click): boolean => (c === "b" ? txB : txA);
const end = (c: Click) => { if (c === "b") txB = false; else txA = false; };
export const load = (c: Click) => { if (pc[c] !== 0) return; pc = { ...pc, [c]: open(c) ? 1 : 9 }; };
export const peek = (c: Click) => {
  if (pc[c] !== 1) return;
  if (!nonce && BROKEN_LATE_CLICK_ENDS_SIGN_IN) end(c);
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
export const useUpLink = (c: Click) => {
  if (pc[c] !== 4) return;
  if (!nonce && !BROKEN_CONSUME_AFTER_SAVE) {
    pc = { ...pc, [c]: 9 };
    if (BROKEN_LATE_CLICK_ENDS_SIGN_IN) end(c);
    return;
  }
  if (!BROKEN_CONSUME_AFTER_SAVE) nonce = false;
  pc = { ...pc, [c]: 5 };
};
export const save = (c: Click) => {
  if (pc[c] !== 5) return;
  if (!open(c)) { pc = { ...pc, [c]: 9 }; return; }
  end(c); nonce = false; saves += 1;
  pc = { ...pc, [c]: 6 };
};
const onItsWay = (n: number): boolean => n === 4 || n === 5;
export const oneLinkOneSignIn = () => saves <= 1;
export const acceptedLoginIsSaved = () => !accepted || saves > 0 || onItsWay(pc.a1) || onItsWay(pc.a2) || onItsWay(pc.b);
