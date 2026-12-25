// The one Wilma session of all tool calls (src/wilma.ts useWorker; pooledSession
// and rememberSession in src/vendor/wilmai/agent-data.ts). The calls of one
// isolate share a client, which keeps the session store it was made with; the
// store is one setting for the isolate, which each call sets again. A vault
// stub works only in the request that made it. Elsewhere it throws, which the
// tool layer takes for "nothing saved", so a store that holds one loses the
// session. Wilma may end the session once, and each login ends the one before.
// Test: e2e/session.e2e.ts, on the bundled Worker.
const BROKEN_STORE_KEEPS_STUB = false; // the store holds the stub of the call that set it, instead of making one at each use
type Call = "c1" | "c2" | "c3";
let saved = 1; let live = 1; let made = 1;  // the vault's session, the one Wilma accepts (0 none), how many it has made
let ended = false;
let store: "" | Call = ""; let kept: "" | Call = ""; // who set the isolate's store, and the one the client keeps
let client = 0;                             // the shared client's session, 0 no client yet
let pc = { c1: 0, c2: 0, c3: 0 };           // 0 not come, 1 set the store, 2 has the client, 3 its session has ended, 4 answered
let needless = false; let lost = false;     // a login while the saved session was live; a new session that wasn't saved
const works = (madeBy: "" | Call, c: Call) => !BROKEN_STORE_KEEPS_STUB || madeBy === c;
const logIn = (c: Call, from: "" | Call) => {
  if (live !== 0 && saved === live) needless = true;
  made += 1; live = made; client = made;
  if (works(from, c)) saved = made; else lost = true;
};
export const arrives = (c: Call) => { if (pc[c] !== 0) return; store = c; pc = { ...pc, [c]: 1 }; };
export const takesClient = (c: Call) => {
  if (pc[c] !== 1) return;
  pc = { ...pc, [c]: 2 };
  if (client !== 0) return;
  kept = store;
  if (works(store, c)) client = saved; else logIn(c, store);
};
export const asksWilma = (c: Call) => { if (pc[c] !== 2) return; pc = { ...pc, [c]: client === live ? 4 : 3 }; };
export const recovers = (c: Call) => {      // the newest saved session if it's another one, else a login
  if (pc[c] !== 3) return;
  pc = { ...pc, [c]: 2 };
  if (client === live) return;
  if (works(kept, c) && live !== 0 && saved === live) client = saved; else logIn(c, kept);
};
export const wilmaEndsSession = () => { if (ended) return; ended = true; live = 0; };
export const liveSessionIsContinued = () => !needless;
export const newSessionIsSaved = () => !lost;
