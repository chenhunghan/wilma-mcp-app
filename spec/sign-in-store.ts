// The sign-in rows (src/vault.ts putSignIn, getSignIn via getExpiring,
// updateSignIn, deleteSignIn, saveLoginFor). putSignIn makes a fresh id, so
// it only touches another row, but sweeps expired tx: rows first; getSignIn
// deletes an expired row. updateSignIn looks at whether the row is at the
// stage the request loaded, saveLoginFor at whether it exists; neither looks
// at its expiry. Two requests for one sign-in each load it, then write the
// next step or save the login (which finishes it).
// Accepted, not a rule here: updateSignIn can renew a row that just expired
// and is still stored (the sign-in then lasts one step longer).
const BROKEN_SAVE_THEN_FINISH = false;  // save the login, then finish with a separate delete
const BROKEN_STAGE_NOT_CHECKED = false; // a step written whatever stage the row is at
type Req = "r1" | "r2";
let a = 1;            // row a: 0 none, 1 live, 2 expired and still stored
let stage = 0; let loaded = { r1: 0, r2: 0 }; let steps = 0; // steps: how many were saved
let expired = false; let puts = 0;
let pc = { r1: 0, r2: 0 }; // 0 opened, 1 loaded, 2 step written, 3 login saved, 4 finished, 9 refused
let completes = 0; let finishedDeleted = false; let savedButNotConnected = false;
export const rowExpires = () => { if (expired || a !== 1) return; expired = true; a = 2; };
export const load = (r: Req) => {
  if (pc[r] !== 0) return;
  if (a === 1) { pc = { ...pc, [r]: 1 }; loaded = { ...loaded, [r]: stage }; return; }
  if (a === 2) a = 0;
  pc = { ...pc, [r]: 9 };
};
export const putSignInSweeps = () => { if (puts !== 0) return; puts = 1; if (a === 2) a = 0; };
export const updateStep = (r: Req) => {
  if (pc[r] !== 1) return;
  pc = { ...pc, [r]: 2 };
  if (a === 0) return;
  if (stage !== loaded[r] && !BROKEN_STAGE_NOT_CHECKED) return;
  a = 1; stage = loaded[r] + 1; steps += 1;
};
export const saveLogin = (r: Req) => {
  if (pc[r] !== 1) return;
  if (BROKEN_SAVE_THEN_FINISH) { pc = { ...pc, [r]: 3 }; return; }
  if (a === 0) { pc = { ...pc, [r]: 9 }; return; }
  a = 0; finishedDeleted = true; completes += 1; pc = { ...pc, [r]: 4 };
};
export const finish = (r: Req) => {
  if (pc[r] !== 3) return;
  pc = { ...pc, [r]: 4 };
  if (a === 0) { savedButNotConnected = true; return; }
  a = 0; finishedDeleted = true; completes += 1;
};
export const completesAtMostOnce = () => completes <= 1;
export const finishedStaysFinished = () => !(finishedDeleted && a !== 0);
export const noStepReplacesAnother = () => stage === steps;
export const savedLoginMeansConnected = () => !savedButNotConnected;
