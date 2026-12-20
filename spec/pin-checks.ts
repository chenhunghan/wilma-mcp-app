// The owner PIN (src/vault.ts checkPin, run one at a time by serial()):
// F wrong PINs from one network lock it for L; C wrong PINs from everyone
// in any window W refuse every PIN. Scaled: F=2 for 5, L=2 for 15 min,
// C=2 for 50, W=4 for 24 h. Race test: test/races.test.ts "PIN checks".
const BROKEN_FIXED_DAY_WINDOW = false; // the daily count as a window fixed at its first wrong PIN
const F = 2; const L = 2; const C = 2; const W = 4; const MAXT = 6;
type Client = "a" | "b";
let now = 0;
let fails: number[] = [];                                           // "pin-fails"
let day = { count: 0, exp: 0 };                                     // the old "rate:pin-day"
let pinA = { present: false, failures: 0, lockedUntil: 0, exp: 0 }; // "pin:<client>"
let pinB = { present: false, failures: 0, lockedUntil: 0, exp: 0 };
let wlA: number[] = []; let wlB: number[] = []; let compared: number[] = []; // what happened, for the rules
let sawOkWhileLocked = false; let sawCompareWhileLocked = false;
const lockEnd = (wl: number[]): number => {
  let end = 0;
  for (let i = 0; i + F - 1 < wl.length; i++) {
    if (wl[i + F - 1] - wl[i] < L && wl[i + F - 1] + L > end) end = wl[i + F - 1] + L;
  }
  return end;
};
export const tick = () => { if (now >= MAXT) return; now += 1; };
export const checkPin = (client: Client, right: boolean) => {
  const recent = fails.filter((t) => t > now - W);
  const d = day.exp > now ? day : { count: 0, exp: now + W };
  if (BROKEN_FIXED_DAY_WINDOW ? d.count >= C : recent.length >= C) return; // locked-for-all
  const saved = client === "a" ? pinA : pinB;
  const wl = client === "a" ? wlA : wlB;
  const st = saved.present && saved.exp > now ? saved : { present: false, failures: 0, lockedUntil: 0, exp: 0 };
  const shouldBeLocked = now < lockEnd(wl);
  if (st.lockedUntil > now) return;                                // locked
  if (right) {
    if (shouldBeLocked) sawOkWhileLocked = true;
    const cleared = { present: false, failures: 0, lockedUntil: 0, exp: 0 };
    if (client === "a") { pinA = cleared; wlA = []; } else { pinB = cleared; wlB = []; }
    return;
  }
  if (shouldBeLocked) sawCompareWhileLocked = true;
  fails = [...recent, now];
  day = { count: d.count + 1, exp: d.exp };
  compared = [...compared, now];
  const failures = st.failures + 1;
  const nwl = [...wl, now];
  if (client === "a") wlA = nwl; else wlB = nwl;
  let next = { present: true, failures, lockedUntil: 0, exp: now + L };
  if (failures >= F) next = { present: true, failures: 0, lockedUntil: now + L, exp: now + L };
  if (client === "a") pinA = next; else pinB = next;
};
export const rightPinRefusedWhileLocked = () => !sawOkWhileLocked && !sawCompareWhileLocked;
export const perNetworkLocksAfterF = () => {
  const check = (wl: number[]) => { let n = 0; for (let i = 0; i < wl.length; i++) if (wl[i] > now - L) n += 1; return n <= F; };
  return check(wlA) && check(wlB);
};
export const atMostCWrongInAnyWindow = () => {
  let n = 0; for (let i = 0; i < compared.length; i++) if (compared[i] > now - W) n += 1; return n <= C;
};
