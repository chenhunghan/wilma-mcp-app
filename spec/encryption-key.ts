// The generated encryption key in the vault (src/crypto.ts Sealer.derive; for
// what the Worker's requests share, see generated-key.ts). The vault's object keeps one Sealer for as long as it lives,
// and every PIN, sign-in and tool call needs its key, which another object
// has. That object can be away for a moment, as when a deploy restarts it, and
// a load under way then fails. Test: test/vault.test.ts "asks for the
// encryption key again after a failed load".
const BROKEN_KEEPS_FAILURE = false;   // a failed load is kept like one that worked
const BROKEN_LOADS_FOR_EACH = false;  // calls made together don't share a load
type Call = "c1" | "c2" | "c3";
let away = false; let restarts = 0;
let key: "none" | "loading" | "loaded" | "failed" = "none"; // what the Sealer keeps
let loads = 0;                                              // under way
let pc = { c1: 0, c2: 0, c3: 0 };                           // 0 not come, 1 waits for the key, 2 has it, 3 failed
let failedByOldLoad = false;
const settle = (to: number) => { pc = { c1: pc.c1 === 1 ? to : pc.c1, c2: pc.c2 === 1 ? to : pc.c2, c3: pc.c3 === 1 ? to : pc.c3 }; };
export const restart = () => { if (away || restarts >= 1) return; away = true; restarts += 1; };
export const back = () => { if (!away) return; away = false; };
export const call = (c: Call) => {
  if (pc[c] !== 0) return;
  if (key === "loaded") { pc = { ...pc, [c]: 2 }; return; }
  if (key === "failed") { failedByOldLoad = true; pc = { ...pc, [c]: 3 }; return; }
  if (key === "none" || BROKEN_LOADS_FOR_EACH) loads += 1;
  key = "loading"; pc = { ...pc, [c]: 1 };
};
export const loadEnds = () => {
  if (key !== "loading") return;
  loads = 0;
  if (!away) { key = "loaded"; settle(2); return; }
  key = BROKEN_KEEPS_FAILURE ? "failed" : "none"; settle(3);
};
export const failsOnlyWithItsOwnLoad = () => !failedByOldLoad;
export const oneLoadAtATime = () => loads <= 1;
