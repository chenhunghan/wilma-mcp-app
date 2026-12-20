// Settings stays open 15 minutes after the PIN (src/settings.ts): a signed
// cookie with the vault's settings epoch. Close settings and a new
// OWNER_PIN move the epoch on (src/vault.ts bumpSettingsEpoch), which
// closes every open page, also one whose cookie was copied.
// Unit tests: test/settings.test.ts, test/vault.test.ts.
const BROKEN_STATELESS = false; // the cookie checked by signature and expiry only
const OPEN = 3; const MAXT = 6;
let now = 0; let epoch = 0;
let cookie = { exp: 0, epoch: -1 }; let copy = { exp: 0, epoch: -1 }; let hasCopy = false;
let closedAt = -1; let openedAfterClose = false; let pins = 0;
const isOpen = (c: { exp: number; epoch: number }) => c.exp > now && (BROKEN_STATELESS || c.epoch === epoch);
export const tick = () => { if (now >= MAXT) return; now += 1; };
export const enterPin = () => { if (pins >= 2 || isOpen(cookie)) return; pins += 1; cookie = { exp: now + OPEN, epoch }; };
export const copyCookie = () => { if (hasCopy || !isOpen(cookie)) return; copy = cookie; hasCopy = true; };
export const closeSettings = () => { if (!isOpen(cookie) || epoch >= 2) return; cookie = { exp: 0, epoch: -1 }; epoch += 1; closedAt = now; };
export const ownerChangesPin = () => { if (epoch >= 2) return; epoch += 1; closedAt = now; };
// The copy is tried after a close; a cookie issued after that close is a new session, not this copy
export const useCopy = () => { if (!hasCopy || closedAt < 0 || copy.epoch >= epoch) return; if (isOpen(copy)) openedAfterClose = true; };
export const closingClosesEveryCopy = () => !openedAfterClose;
