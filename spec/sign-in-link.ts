// A one-time sign-in link (src/authorize.ts attemptLogin, src/vault.ts
// consumeLinkNonce): opened twice, both sign-ins log in to Wilma; the link
// is used up before the login is saved, so one saves and the other stops.
// Race test: test/races.test.ts "one sign-in link".
const BROKEN_CONSUME_AFTER_SAVE = false; // the link used up after saving, its answer ignored
type Tx = "t1" | "t2";
let nonce = true;
let pc = { t1: 0, t2: 0 }; // 0 opened, 1 peeked, 2 reserved, 3 logged in at Wilma, 4 saved, 5 finished, 9 stopped
let saves = 0; let finished = 0;
export const peek = (t: Tx) => { if (pc[t] !== 0) return; pc = { ...pc, [t]: nonce ? 1 : 9 }; };
export const reserve = (t: Tx) => { if (pc[t] !== 1) return; pc = { ...pc, [t]: 2 }; };
export const login = (t: Tx) => { if (pc[t] !== 2) return; pc = { ...pc, [t]: 3 }; };
export const save = (t: Tx) => {
  if (pc[t] !== 3) return;
  if (!BROKEN_CONSUME_AFTER_SAVE) {
    if (!nonce) { pc = { ...pc, [t]: 9 }; return; }
    nonce = false;
  }
  saves += 1;
  pc = { ...pc, [t]: 4 };
};
export const finish = (t: Tx) => {
  if (pc[t] !== 4) return;
  if (BROKEN_CONSUME_AFTER_SAVE) nonce = false;
  pc = { ...pc, [t]: 5 }; finished += 1;
};
export const oneLinkOneSignIn = () => saves <= 1 && finished <= 1;
