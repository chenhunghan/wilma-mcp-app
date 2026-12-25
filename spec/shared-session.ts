// The one Wilma session of all tool calls (src/wilma.ts useWorker and
// withAccess; pooledSession and rememberSession in
// src/vendor/wilmai/agent-data.ts). The calls of one isolate share a client and
// its login, and the client keeps the session store it was made with; the
// store is one setting for the isolate, which each call sets again. A vault
// stub works only in the request that made it. Elsewhere it throws, which the
// tool layer takes for "nothing saved", so a store that holds one loses the
// session. A login ends for nobody when the request that began it ends first:
// when the assistant gives a call up, the call goes on (src/server.ts,
// `finish`), but Cloudflare ends it after 30 seconds all the same. Wilma may
// end the session once, and each login ends the one before. Tests:
// e2e/session.e2e.ts, on the bundled Worker; race test "a login that
// Cloudflare cut short".
const BROKEN_STORE_KEEPS_STUB = false; // the store holds the stub of the call that set it, instead of making one at each use
const BROKEN_GIVEN_UP_ENDS = false;    // a call that's given up ends at once, with the login it began
const BROKEN_KEEPS_CUT_LOGIN = false;  // the client whose login was cut short stays the shared one
type Call = "c1" | "c2" | "c3";
let saved = 1; let live = 1; let made = 1;  // the vault's session, the one Wilma accepts (0 none), how many it has made
let ended = false;
let store: "" | Call = ""; let kept: "" | Call = ""; // who set the isolate's store, and the one the client keeps
let client = 0;                             // the shared client's session, 0 no client yet
let login: "" | Call = "";                  // who began the login under way
let pc = { c1: 0, c2: 0, c3: 0 };           // 0 not come, 1 set the store, 2 has the client, 3 its session has ended, 4 answered, 5 waits for the login, 6 told to try again, 7 given up
let slow = false; let cut = false;          // Wilma takes longer than 30 seconds; the login's request has ended
let met = false; let metAgain = false;      // a call met the cut login; another one did later
let needless = false; let lost = false;     // a login while the saved session was live; a new session that wasn't saved
const works = (madeBy: "" | Call, c: Call) => !BROKEN_STORE_KEEPS_STUB || madeBy === c;
const allWaiting = (to: number) => { pc = { c1: pc.c1 === 5 ? to : pc.c1, c2: pc.c2 === 5 ? to : pc.c2, c3: pc.c3 === 5 ? to : pc.c3 }; };
const logIn = (c: Call) => { if (live !== 0 && saved === live) needless = true; login = c; pc = { ...pc, [c]: 5 }; };
export const arrives = (c: Call) => { if (pc[c] !== 0) return; store = c; pc = { ...pc, [c]: 1 }; };
export const takesClient = (c: Call) => {
  if (pc[c] !== 1) return;
  if (login !== "" && client === 0) { pc = { ...pc, [c]: 5 }; return; }
  pc = { ...pc, [c]: 2 };
  if (client !== 0) return;
  kept = store;
  if (works(store, c)) client = saved; else logIn(c);
};
export const asksWilma = (c: Call) => { if (pc[c] !== 2) return; pc = { ...pc, [c]: login !== "" ? 5 : client === live ? 4 : 3 }; };
export const recovers = (c: Call) => {      // the newest saved session if it's another one, else a login
  if (pc[c] !== 3) return;
  if (login !== "") { pc = { ...pc, [c]: 5 }; return; }
  pc = { ...pc, [c]: 2 };
  if (client === live) return;
  if (works(kept, c) && live !== 0 && saved === live) client = saved; else logIn(c);
};
export const loginEnds = () => {
  if (login === "" || cut) return;
  made += 1; live = made; client = made;
  if (works(kept, login)) saved = made; else lost = true;
  login = ""; allWaiting(2);
};
export const givesUp = (c: Call) => {       // the one that began the login; the others wait for it
  if (login !== c || pc[c] !== 5) return;
  pc = { ...pc, [c]: 7 };
  if (BROKEN_GIVEN_UP_ENDS) cut = true;
};
export const wilmaIsSlow = () => { if (login === "" || cut || pc[login] !== 7) return; slow = true; cut = true; };
export const meetsCutLogin = (c: Call) => {
  if (pc[c] !== 5 || !cut) return;
  if (met) metAgain = true;
  met = true; allWaiting(6);
  if (!BROKEN_KEEPS_CUT_LOGIN) { login = ""; client = 0; cut = false; }
};
export const wilmaEndsSession = () => { if (ended) return; ended = true; live = 0; };
export const liveSessionIsContinued = () => !needless;
export const newSessionIsSaved = () => !lost;
export const givenUpLoginIsFinished = () => !met || slow;
export const cutLoginIsMetOnce = () => !metAgain;
