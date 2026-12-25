// A form that changes Wilma (src/transport.ts workersTransport, src/writes.ts
// sendOnce, around the library's submit): Wilma answers a message with a
// redirect, and the library reads that page too. Another login to the account
// can end the session at any moment, and the library says "nothing was sent"
// for a logout on either page, and "refused" for an error's status (such as 429)
// on either. Only the answer to the form itself tells. Tests: test/races.test.ts
// "a session that ends while a form is sent" and "Wilma's no to a form".
const BROKEN_TRUSTS_LIBRARY = false; // "nothing was sent" is passed on whichever page it came from
const BROKEN_TRUSTS_STATUS = false;  // so is "refused"
const BROKEN_NEVER_SURE = false;     // and never passed on: a form that Wilma refused may have been sent
let live = true; let got = false; let taken = false;
let at: "ready" | "answered" | "said sent" | "said nothing sent" | "said refused" | "said may be sent" = "ready";
export const loginElsewhere = () => { live = false; };
const loggedOut = () => { at = BROKEN_NEVER_SURE || (taken && !BROKEN_TRUSTS_LIBRARY) ? "said may be sent" : "said nothing sent"; };
export const post = () => { if (at !== "ready") return; if (!live) { loggedOut(); return; } got = true; taken = true; at = "answered"; };
export const readsPage = () => { if (at !== "answered") return; if (live) at = "said sent"; else loggedOut(); };
const status = () => { at = BROKEN_NEVER_SURE || (taken && !BROKEN_TRUSTS_STATUS) ? "said may be sent" : "said refused"; };
export const formGetsAnError = () => { if (at === "ready" && live) status(); };
export const pageGetsAnError = () => { if (at === "answered" && live) status(); };
export const refusedIsTrue = () => at !== "said refused" || !got;
export const nothingSentIsTrue = () => at !== "said nothing sent" || !got;
export const doubtHasAReason = () => at !== "said may be sent" || got;
