// Forget (src/vault.ts forgetLogin: login, session, every tx: and link: row,
// in serial()) against requests that loaded their state before it ran.
// Sign-in "a" is on /authorize, "s" on /signin with a link (src/authorize.ts
// attemptLogin): load, Wilma login, consumeLinkNonce (signin only), then
// saveLoginFor, which deletes the sign-in and saves in one turn or stops.
// Tool call "t": a Wilma login, then the session store's saveSession, which
// writes only while a login is saved. Tests: test/races.test.ts "Forget".
const BROKEN_SAVE_WITHOUT_CLAIM = false;   // the login saved without checking the sign-in still exists
const BROKEN_SESSION_ANYTIME = false;      // saveSession writes whether or not a login is saved
type Id = "a" | "s";
let tx = { a: true, s: true }; let link = true; let loginSaved = false; let session = false; let forgot = false;
let pc = { a: 0, s: 0 }; // 0 opened, 1 loaded, 2 logged in at Wilma, 3 link used up, 4 saved, 5 finished, 9 stopped
let tool = 0;
let savedAfterForget = false; let sessionAfterForget = false; let alreadyDoneAfterSave = false;
export const ownerSavesLogin = () => { if (loginSaved || forgot) return; loginSaved = true; session = true; };
export const load = (k: Id) => { if (pc[k] !== 0 || !tx[k]) return; pc = { ...pc, [k]: 1 }; };
export const wilmaLogin = (k: Id) => { if (pc[k] !== 1) return; pc = { ...pc, [k]: 2 }; };
export const useUpLink = (k: Id) => {
  if (pc[k] !== 2) return;
  if (k === "a") { pc = { ...pc, a: 3 }; return; }
  if (!link) { pc = { ...pc, s: 9 }; return; }
  link = false; pc = { ...pc, s: 3 };
};
export const saveLogin = (k: Id) => {
  if (pc[k] !== 3) return;
  if (!BROKEN_SAVE_WITHOUT_CLAIM) {
    if (!tx[k]) { pc = { ...pc, [k]: 9 }; return; }
    tx = { ...tx, [k]: false };
  }
  loginSaved = true; session = true; pc = { ...pc, [k]: 4 };
  if (forgot) savedAfterForget = true;
};
export const finish = (k: Id) => {
  if (pc[k] !== 4) return;
  pc = { ...pc, [k]: 5 };
  if (!BROKEN_SAVE_WITHOUT_CLAIM) return;       // saveLoginFor already finished it
  if (!tx[k]) alreadyDoneAfterSave = true;
  tx = { ...tx, [k]: false };
};
export const forget = () => { if (forgot) return; forgot = true; loginSaved = false; session = false; tx = { a: false, s: false }; link = false; };
export const toolReadsLogin = () => { if (tool !== 0 || !loginSaved) return; tool = 1; };
export const toolLogsIn = () => { if (tool !== 1) return; tool = 2; };
export const toolSavesSession = () => {
  if (tool !== 2) return;
  tool = 3;
  if (!BROKEN_SESSION_ANYTIME && !loginSaved) return;
  session = true;
  if (forgot) sessionAfterForget = true;
};
export const noLoginAfterForget = () => !savedAfterForget;
export const noSessionAfterForget = () => !sessionAfterForget;
export const savedMeansConnected = () => !alreadyDoneAfterSave;
