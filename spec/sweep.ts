// Sweeping expired rows (src/vault.ts sweep): at most once per window per
// prefix. Scaled: E=2 for 10 min, W=3 for 15 min.
const BROKEN_NO_THROTTLE = false; // a sweep on every write
const BROKEN_SWEEP_LIVE = false;  // a sweep deletes rows whether or not they expired
const E = 2; const W = 3; const MAXT = 7;
let now = 0; let rec = { exists: true, exp: W }; let lastSweep = -9; let sweeps = 0;
let loaded = false; let deletedLive = false;
export const tick = () => { if (now >= MAXT) return; now += 1; };
export const requestLoads = () => { if (loaded || !rec.exists || rec.exp <= now) return; loaded = true; };
export const requestRenews = () => { if (!loaded) return; loaded = false; rec = { exists: true, exp: now + W }; };
export const sweep = () => {
  if (!BROKEN_NO_THROTTLE && now - lastSweep < E) return;
  if (sweeps > MAXT + 2) return;
  lastSweep = now; sweeps += 1;
  if (rec.exists && rec.exp > now && !BROKEN_SWEEP_LIVE) return;
  if (rec.exists && rec.exp > now) deletedLive = true;
  if (rec.exists) rec = { exists: false, exp: 0 };
};
export const neverDeletesLiveRows = () => !deletedLive;
export const atMostOnceAWindow = () => sweeps <= Math.floor(now / E) + 1;
