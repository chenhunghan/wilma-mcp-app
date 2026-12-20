// Disconnecting an app (src/settings.ts disconnect, src/index.ts). The OAuth
// library's token refresh reads the grant, then writes it back with a new
// token; a revoke between those steps is undone. Disconnect first records
// the grant id (src/vault.ts markGrantRevoked); /mcp and /token refuse it.
// Unit tests: test/settings.test.ts, test/vault.test.ts.
const BROKEN_NO_TOMBSTONE = false; // only the library's revoke
let grant = true; let tombstone = false; let disconnected = false;
let refreshRead = false; let refreshes = 0; let acceptedAfter = false;
const refused = () => !BROKEN_NO_TOMBSTONE && tombstone;
export const refreshStarts = () => { if (refreshRead || refreshes > 1 || !grant || refused()) return; refreshRead = true; };
export const refreshWrites = () => { if (!refreshRead) return; refreshRead = false; refreshes += 1; grant = true; };
export const ownerDisconnects = () => { if (disconnected) return; disconnected = true; tombstone = true; grant = false; };
export const appCallsMcp = () => { if (grant && !refused() && disconnected) acceptedAfter = true; };
export const disconnectedAppRefused = () => !acceptedAfter;
