// Forget (src/vault.ts forgetLogin: login, session, every tx: and link: row,
// in serial()) and a login to another account, against requests that loaded
// their state before it ran. The owner's first login is account A's. Sign-in
// "a" is on /authorize, "s" on /signin with a link, both to account B
// (src/signin.ts attemptLogin): load, Wilma login, consumeLinkNonce (signin
// only), then saveLoginFor, which deletes the sign-in and saves in one turn or
// stops. Tool call "t" (src/wilma.ts withAccess) reads the login, then goes on
// with the saved session (loadSession) or logs in and saves its own
// (saveSession). Logout "o" reads the login, ends that session in Wilma, then
// removes it (removeSession). Those three work only while the saved login is
// of the account they mean. Tests: test/races.test.ts "Forget" and "another
// Wilma account saved while a tool call uses the old one".
const BROKEN_SAVE_WITHOUT_CLAIM = false;    // the login saved without checking the sign-in still exists
const BROKEN_SESSION_ANYTIME = false;       // saveSession writes whether or not a login is saved
const BROKEN_SESSION_OF_ANY_LOGIN = false;  // saveSession writes while any login is saved, whoever's session it is
const BROKEN_LOADS_ANYONES = false;         // loadSession gives a call the session of an account it didn't mean
const BROKEN_REMOVES_ANYONES = false;       // removeSession removes the session of an account it didn't mean
type Id = "a" | "s";
type Account = "" | "A" | "B";
let tx = { a: true, s: true }; let link = true; let login: Account = ""; let session: Account = ""; let forgot = false;
let pc = { a: 0, s: 0 }; // 0 opened, 1 loaded, 2 logged in at Wilma, 3 link used up, 4 saved, 5 finished, 9 stopped
let tool = 0; let toolAs: Account = ""; let out = 0; let outOf: Account = "";
let savedAfterForget = false; let sessionAfterForget = false; let alreadyDoneAfterSave = false;
let actedAsAnother = false; let removedAnothers = false;
export const ownerSavesLogin = () => { if (login !== "" || forgot) return; login = "A"; session = "A"; };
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
  login = "B"; session = "B"; pc = { ...pc, [k]: 4 };
  if (forgot) savedAfterForget = true;
};
export const finish = (k: Id) => {
  if (pc[k] !== 4) return;
  pc = { ...pc, [k]: 5 };
  if (!BROKEN_SAVE_WITHOUT_CLAIM) return;       // saveLoginFor already finished it
  if (!tx[k]) alreadyDoneAfterSave = true;
  tx = { ...tx, [k]: false };
};
export const forget = () => { if (forgot) return; forgot = true; login = ""; session = ""; tx = { a: false, s: false }; link = false; };
export const toolReadsLogin = () => { if (tool !== 0 || login === "") return; tool = 1; toolAs = login; };
export const toolContinuesSession = () => {
  if (tool !== 1 || session === "" || (!BROKEN_LOADS_ANYONES && login !== toolAs)) return;
  tool = 3;
  if (session !== toolAs) actedAsAnother = true;
};
export const toolLogsIn = () => { if (tool !== 1) return; tool = 2; };
export const toolSavesSession = () => {
  if (tool !== 2) return;
  tool = 3;
  if (!BROKEN_SESSION_ANYTIME && login === "") return;
  if (!BROKEN_SESSION_ANYTIME && !BROKEN_SESSION_OF_ANY_LOGIN && login !== toolAs) return;
  session = toolAs;
  if (forgot) sessionAfterForget = true;
};
export const logoutReadsLogin = () => { if (out !== 0 || login === "") return; out = 1; outOf = login; };
export const logoutRemovesSession = () => {
  if (out !== 1) return;
  out = 2;
  if (!BROKEN_REMOVES_ANYONES && login !== outOf) return;
  if (session !== "" && session !== outOf) removedAnothers = true;
  session = "";
};
export const noLoginAfterForget = () => !savedAfterForget;
export const noSessionAfterForget = () => !sessionAfterForget;
export const savedMeansConnected = () => !alreadyDoneAfterSave;
export const sessionIsTheSavedAccounts = () => session === "" || session === login;
export const callsActAsTheirLogin = () => !actedAsAnother;
export const logoutEndsOnlyItsOwn = () => !removedAnothers;
