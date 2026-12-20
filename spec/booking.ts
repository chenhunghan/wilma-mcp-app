// wilma_answer_invitation (src/booking.ts answerInvitationWith, then the
// library's answerInvitation): two calls, each naming a slot and its start.
// Each reads the invitation, checks the start and the slot's state, the
// library reads it again and posts once. Wilma may change meanwhile.
// Unit tests: test/booking.test.ts.
const BROKEN_NO_TOOL_CHECK = false;      // the tool doesn't check the start and state it read
const BROKEN_NO_LIBRARY_RECHECK = false; // the library posts without reading the slot's state again
type Call = "c1" | "c2"; type Slot = "s1" | "s2";
const slotOf = (c: Call): Slot => (c === "c1" ? "s1" : "s2");
const named = (c: Call): number => (c === "c1" ? 1 : 2);
let startOf = { s1: 1, s2: 2 }; let stateOf = { s1: 0, s2: 0 }; // 0 open, 1 chosen, 2 chosen by another guardian, 3 closed
let editsLeft = 1;
let pc = { c1: 0, c2: 0 };
let readStart = { c1: 0, c2: 0 }; let readState = { c1: 0, c2: 0 };
let posts = { c1: 0, c2: 0 }; let postedPastChecks = false;
let libSawOpen = { c1: false, c2: false }; let postedOnStaleState = false;
export const anotherGuardianChooses = (s: Slot) => { if (stateOf[s] !== 0) return; stateOf = { ...stateOf, [s]: 2 }; };
export const signUpCloses = (s: Slot) => { if (stateOf[s] !== 0) return; stateOf = { ...stateOf, [s]: 3 }; };
export const teacherMovesStart = (s: Slot) => {
  if (editsLeft === 0) return;
  editsLeft = 0;
  startOf = { ...startOf, [s]: startOf[s] === 1 ? 2 : 1 };
};
export const read = (c: Call) => {
  if (pc[c] !== 0) return;
  const s = slotOf(c);
  pc = { ...pc, [c]: 1 };
  readStart = { ...readStart, [c]: startOf[s] }; readState = { ...readState, [c]: stateOf[s] };
};
export const check = (c: Call) => {
  if (pc[c] !== 1) return;
  pc = { ...pc, [c]: BROKEN_NO_TOOL_CHECK || (readStart[c] === named(c) && readState[c] === 0) ? 2 : 9 };
};
export const libraryRead = (c: Call) => {
  if (pc[c] !== 2) return;
  const open = stateOf[slotOf(c)] === 0;
  libSawOpen = { ...libSawOpen, [c]: open };
  pc = { ...pc, [c]: BROKEN_NO_LIBRARY_RECHECK || open ? 3 : 9 };
};
export const post = (c: Call) => {
  if (pc[c] !== 3) return;
  const s = slotOf(c);
  pc = { ...pc, [c]: 4 };
  posts = { ...posts, [c]: posts[c] + 1 };
  if (readStart[c] !== named(c) || readState[c] !== 0) postedPastChecks = true;
  if (!libSawOpen[c]) postedOnStaleState = true;
  if (stateOf[s] === 0) stateOf = { ...stateOf, [s]: 1 };
};
export const atMostOnePostPerCall = () => posts.c1 <= 1 && posts.c2 <= 1;
export const neverPostsAfterAMismatchOrClosedSlot = () => !postedPastChecks;
// The library's own read, just before its post, saw the slot open
export const postsOnlyOnAFreshOpenState = () => !postedOnStaleState;
