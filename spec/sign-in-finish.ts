// One sign-in on /authorize (src/authorize.ts signInStep and finish,
// src/vault.ts updateSignIn and deleteSignIn): three requests for the same
// sign-in, each loading it, then writing its step back or finishing.
// Finishing deletes the sign-in, and only the request whose delete removed
// it completes; a step is written back only while the sign-in exists.
// Race tests: "one sign-in on /authorize", "a finished sign-in stays finished".
const BROKEN_FINISH_WITHOUT_CLAIM = false; // finish without checking the delete removed it
const BROKEN_WRITE_BACK_ANYWAY = false;    // a step written back after another request finished it
const BROKEN_WRONG_PIN_ADVANCES = false;   // a wrong PIN moves the sign-in on to the Wilma step
type Req = "r1" | "r2" | "r3";
type Outcome = "ok" | "code" | "fail";
let hasSaved: boolean;                       // a Wilma login is saved: both starts are checked
let rec = { exists: true, stage: 0 };        // 0 PIN, 1 Wilma or school, 2 two-step code
let pc = { r1: 0, r2: 0, r3: 0 }; let snap = { r1: 0, r2: 0, r3: 0 };
let pinOk = false; let completes = 0; let completedWithoutPin = false;
const writeBack = (stage: number) => { if (rec.exists || BROKEN_WRITE_BACK_ANYWAY) rec = { exists: true, stage }; };
const finishNow = () => {
  const removed = rec.exists;
  rec = { exists: false, stage: 0 };
  if (removed || BROKEN_FINISH_WITHOUT_CLAIM) completes += 1;
};
export const load = (r: Req) => {
  if (pc[r] !== 0 || !rec.exists) return;
  pc = { ...pc, [r]: 1 }; snap = { ...snap, [r]: rec.stage };
};
export const submit = (r: Req, pin: boolean, relogin: boolean, wilma: Outcome) => {
  if (pc[r] !== 1) return;
  pc = { ...pc, [r]: 2 };
  const stage = snap[r];
  if (stage === 0) {
    if (!pin) { writeBack(BROKEN_WRONG_PIN_ADVANCES ? 1 : 0); return; }
    pinOk = true;
    if (hasSaved && !relogin) { finishNow(); return; }
    writeBack(1);
    return;
  }
  if (wilma === "ok") { if (!pinOk) completedWithoutPin = true; finishNow(); return; }
  if (wilma === "code" && stage === 1) { writeBack(2); return; }
  writeBack(stage);
};
export const neverFinishesWithoutPin = () => !completedWithoutPin && (completes === 0 || pinOk);
export const completesAtMostOnce = () => completes <= 1;
