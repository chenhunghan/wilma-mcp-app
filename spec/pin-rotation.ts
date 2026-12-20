// A new OWNER_PIN and Settings (src/settings.ts, src/vault.ts resetIfPinChanged
// inside checkPin). The Worker's env has the new PIN at once; the vault
// learns it at its next checkPin: it clears the counters, moves the Settings
// epoch on, then saves the fingerprint. A Settings cookie carries the epoch
// and the PIN's fingerprint, checked against env. A copy of a cookie is tried
// after the rotation. Tests: test/settings.test.ts, test/vault.test.ts.
const BROKEN_COOKIE_WITHOUT_PIN = false; // the cookie carries only the epoch
const BROKEN_FINGERPRINT_FIRST = false;  // the fingerprint is saved before the counters are cleared
let pinGen = 1; let fp = 1;
let epoch = 0; let epochAtRotation = -1;
let dirty = false; let dirtyBeforeRotation = false;
let pc = 0;  // checkPin in serial(): 0 idle, 1 read fingerprint, 2 cleared, 5 bumped, 4 saved
let entry = 0; let forSettings = false; let verified = 0;
let cookie = { has: false, epoch: 0, gen: 0 };
let crashes = 0; let rotated = false; let usedAfterRotation = false;
const valid = () => cookie.has && cookie.epoch === epoch && (BROKEN_COOKIE_WITHOUT_PIN || cookie.gen === pinGen);
export const wrongPins = () => { if (pc !== 0) return; dirty = true; dirtyBeforeRotation = !rotated; };
export const startCheck = (pin: 1 | 2, settings: boolean) => { if (pc !== 0 || verified !== 0) return; pc = 1; entry = pin; forSettings = settings; };
export const readFingerprint = () => { if (pc !== 1) return; pc = fp === pinGen ? 4 : 2; };
export const clearCounters = () => { if (pc !== 2) return; if (!BROKEN_FINGERPRINT_FIRST) { dirty = false; dirtyBeforeRotation = false; } else { fp = pinGen; } pc = 3; };
export const bumpEpoch = () => { if (pc !== 3 || epoch >= 3) return; epoch += 1; pc = 5; };
export const saveFingerprint = () => { if (pc !== 5) return; if (!BROKEN_FINGERPRINT_FIRST) { fp = pinGen; } else { dirty = false; dirtyBeforeRotation = false; } pc = 4; };
export const compare = () => {
  if (pc !== 4) return;
  pc = 0;
  if (entry === pinGen) { if (forSettings) verified = entry; } else { dirty = true; }
};
export const mintCookie = () => { if (verified === 0) return; cookie = { has: true, epoch, gen: verified }; verified = 0; };
export const closeSettings = () => { if (!valid() || epoch >= 3) return; epoch += 1; cookie = { has: false, epoch: 0, gen: 0 }; };
export const rotate = () => { if (rotated) return; rotated = true; pinGen = 2; pc = 0; epochAtRotation = epoch; };
export const crash = () => { if (crashes >= 1) return; crashes += 1; pc = 0; };
export const useCopy = () => { if (!rotated || !valid() || cookie.gen >= pinGen) return; usedAfterRotation = true; };
export const oldCookieDeadAfterRotation = () => !usedAfterRotation;
export const rotationClearsTheOldLockout = () => pc !== 0 || !(rotated && fp === pinGen && dirtyBeforeRotation);
export const rotationMovesTheEpoch = () => pc !== 0 || !(rotated && fp === pinGen && epoch <= epochAtRotation);
