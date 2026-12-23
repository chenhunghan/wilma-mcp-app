// One sign-in on /authorize (src/signin.ts signInStep, showStep and finish,
// src/vault.ts updateSignIn and deleteSignIn): three requests for the same
// sign-in, each loading it, then writing its step back or finishing.
// Finishing deletes the sign-in, and only the request whose delete removed
// it completes; a step is written back only while the sign-in is at the stage
// the request loaded. Race tests: "one sign-in on /authorize", "a finished
// sign-in stays finished", "a sign-in that moved on while Wilma answered".
const BROKEN_FINISH_WITHOUT_CLAIM = false; // finish without checking the delete removed it
const BROKEN_WRITE_BACK_ANYWAY = false;    // a step written back after another request finished it
const BROKEN_STEP_FROM_ANY_STAGE = false;  // a step written back after another request moved the sign-in on
const BROKEN_WRONG_PIN_ADVANCES = false;   // a wrong PIN moves the sign-in on to the Wilma step
type Req = "r1" | "r2" | "r3";
type Outcome = "ok" | "code" | "fail";
let hasSaved: boolean;                       // a Wilma login is saved, so the PIN finishes: both starts are checked
type Rec = { exists: boolean; stage: number; by: Req | "none" };
// stage: 0 PIN, 1 school or Wilma login (two stages in the code, and the owner can go back to the school), 2 two-step code; by: whose password the code step keeps
let rec: Rec = { exists: true, stage: 0, by: "none" };
let pc = { r1: 0, r2: 0, r3: 0 };
let snap: Record<Req, Rec> = { r1: rec, r2: rec, r3: rec };
let pinOk = false; let completes = 0; let completedWithoutPin = false;
let shown = 0; let firstCode: Req | "none" = "none"; // for the rule: the furthest step shown, whose code step came first
const writeBack = (r: Req, stage: number, by: Req | "none") => {
  if (!rec.exists && !BROKEN_WRITE_BACK_ANYWAY) return;
  if (rec.exists && rec.stage !== snap[r].stage && !BROKEN_STEP_FROM_ANY_STAGE) return;
  rec = { exists: true, stage, by };
  if (stage > shown) shown = stage;
  if (firstCode === "none") firstCode = by;
};
const finishNow = () => {
  const removed = rec.exists;
  rec = { exists: false, stage: 0, by: "none" };
  if (removed || BROKEN_FINISH_WITHOUT_CLAIM) completes += 1;
};
export const load = (r: Req) => {
  if (pc[r] !== 0 || !rec.exists) return;
  pc = { ...pc, [r]: 1 }; snap = { ...snap, [r]: rec };
};
export const submit = (r: Req, pin: boolean, wilma: Outcome) => {
  if (pc[r] !== 1) return;
  pc = { ...pc, [r]: 2 };
  const { stage, by } = snap[r];
  if (stage === 0) {
    if (!pin) { writeBack(r, BROKEN_WRONG_PIN_ADVANCES ? 1 : 0, by); return; }
    pinOk = true;
    if (hasSaved) { finishNow(); return; }
    writeBack(r, 1, by);
    return;
  }
  if (wilma === "ok") { if (!pinOk) completedWithoutPin = true; finishNow(); return; }
  if (wilma === "code" && stage === 1) { writeBack(r, 2, r); return; }
  writeBack(r, stage, by);
};
export const neverFinishesWithoutPin = () => !completedWithoutPin && (completes === 0 || pinOk);
export const completesAtMostOnce = () => completes <= 1;
export const neverGoesBack = () => !rec.exists || rec.stage === shown;
export const firstCodeStepStays = () => !rec.exists || rec.by === firstCode;
