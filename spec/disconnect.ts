// Disconnecting an app (src/settings.ts disconnect and connectedApps,
// src/index.ts revokedGrant and the /token and /mcp checks, src/grants.ts)
// against a token refresh in flight. The OAuth library's refresh reads the
// grant, awaits WebCrypto, writes the grant back, then writes a token row;
// its revoke deletes the token rows, then the grant; its /mcp check reads the
// token row only. Disconnect writes a tombstone, revokes and answers; then,
// with nobody waiting for it, it waits 2 s (any steps may happen in it) and
// revokes again. No step has to happen, so a second revoke that fails, stops
// halfway or never runs is checked too. Tests: test/settings.test.ts,
// test/signin-link.test.ts (the content type).
const BROKEN_NO_TOMBSTONE = false;         // disconnect only revokes; /token and /mcp don't look at the tombstone
const BROKEN_TOKEN_CHECK_BYPASSED = false; // /token misses the grant (a Content-Type in capitals, before the fix)
const BROKEN_LIST_SHOWS_REVOKED = false;   // Settings lists a grant a refresh wrote back
const BROKEN_ANSWERS_FIRST = false;        // all of it after the answer, not only the second revoke
type Req = "r1" | "r2";
let grant = true; let tokenRow = true; let tombstone = false;
let owner = 0;  // 0 idle, 1 tombstone, 2 tokens deleted, 3 grant deleted, 4 waited, 5 tokens deleted, 6 grant deleted
let told = false; // the page says "disconnected"
let pc = { r1: 0, r2: 0 }; // 0 idle, 1 passed the /token check, 2 read the grant, 3 wrote it, 4 wrote the token row, 9 refused
let accepted = false; let lateRefreshPassed = false; let toldGoneButListed = false;
const refused = () => !BROKEN_NO_TOMBSTONE && tombstone;
const listed = () => grant && (BROKEN_LIST_SHOWS_REVOKED || !tombstone);
export const ownerMarks = () => { if (owner !== 0) return; owner = 1; tombstone = true; };
export const ownerRevokesTokens = () => { if (owner !== 1 && owner !== 4) return; tokenRow = false; owner += 1; };
export const ownerRevokesGrant = () => { if (owner !== 2 && owner !== 5) return; grant = false; owner += 1; };
export const ownerWaits = () => { if (owner !== 3) return; owner = 4; };
export const pageSaysDisconnected = () => { if (owner < 3 && !BROKEN_ANSWERS_FIRST) return; told = true; };
export const ownerLooksAgain = () => { if (told && listed()) toldGoneButListed = true; };
export const tokenCheck = (r: Req) => {
  if (pc[r] !== 0) return;
  const seen = !BROKEN_TOKEN_CHECK_BYPASSED && refused();
  if ((tombstone || told) && !seen) lateRefreshPassed = true;
  pc = { ...pc, [r]: seen ? 9 : 1 };
};
export const libraryReadsGrant = (r: Req) => { if (pc[r] !== 1) return; pc = { ...pc, [r]: grant ? 2 : 9 }; };
export const libraryWritesGrant = (r: Req) => { if (pc[r] !== 2) return; grant = true; pc = { ...pc, [r]: 3 }; };
export const libraryWritesToken = (r: Req) => { if (pc[r] !== 3) return; tokenRow = true; pc = { ...pc, [r]: 4 }; };
export const appCallsMcp = () => { if ((owner >= 3 || told) && tokenRow && !refused()) accepted = true; };
export const disconnectedAppRefused = () => !accepted;
export const disconnectedMeansNotListed = () => !toldGoneButListed;
export const lateRefreshRefused = () => !lateRefreshPassed;
