// One application for leave at a time (src/vault.ts claimLeave and
// settleLeave, called by src/leave.ts applyLeaveWith): two calls without a
// word about an earlier one, and two that each name the last one that was
// noted when the user looked in Wilma. Each takes its turn, posts, and notes
// how it ended, if that's known. All on one day, for one child and form. A
// turn is named by its time, here a number. Unit tests:
// test/apply-leave.test.ts "a second application".
const BROKEN_NO_TURN = false;           // a call sends without looking at the last one
const BROKEN_LOOK_COUNTS_TWICE = false; // having looked lets every later call through
const BROKEN_UNKNOWN_IS_NO = false;     // an application that nobody knows about is taken for one that wasn't sent
const BROKEN_KEEPS_ONE_BEFORE = false;  // a new turn keeps only the last note, not those before it
const BROKEN_ONLY_LAST_ENDS = false;    // how an earlier one ended isn't noted once a later one has its turn
type Call = "p1" | "p2" | "l1" | "l2"; type Looked = "l1" | "l2";
let pc = { p1: 0, p2: 0, l1: 0, l2: 0 }; // 0 not begun, 1 has its turn, 2 Wilma has it, 3 refused, 4 nobody knows, 9 over
let note = { p1: 0, p2: 0, l1: 0, l2: 0 }; // the turn that the vault keeps, 0 none
let sent = { p1: false, p2: false, l1: false, l2: false }; // noted as sent
let turns = 0;
let looked = { l1: 0, l2: 0 }; // the turn that the call names
let taken = { p1: 0, p2: 0, l1: 0, l2: 0 };
let endUnnoted = false;
const larger = (a: number, b: number): number => (a > b ? a : b);
const last = (): number => larger(larger(note.p1, note.p2), larger(note.l1, note.l2));
const keep = (n: number): number => (BROKEN_KEEPS_ONE_BEFORE && n !== last() ? 0 : n);
export const userLooksInWilma = (c: Looked) => { if (last() === 0 || looked[c] !== 0) return; looked = { ...looked, [c]: last() }; };
const begins = (c: Call) => {
  const kept = { p1: keep(note.p1), p2: keep(note.p2), l1: keep(note.l1), l2: keep(note.l2) };
  turns = turns + 1;
  note = { ...kept, [c]: turns };
  pc = { ...pc, [c]: 1 };
};
export const takesTurn = (c: "p1" | "p2") => {
  if (pc[c] !== 0) return;
  if (last() === 0 || BROKEN_NO_TURN) begins(c); else pc = { ...pc, [c]: 9 };
};
export const takesTurnAfterALook = (c: Looked) => {
  if (pc[c] !== 0 || looked[c] === 0) return;
  if (last() === looked[c] || BROKEN_LOOK_COUNTS_TWICE) begins(c); else pc = { ...pc, [c]: 9 };
};
export const wilmaTakesIt = (c: Call) => { if (pc[c] !== 1) return; taken = { ...taken, [c]: 1 }; pc = { ...pc, [c]: 2 }; };
export const wilmaTakesItAndNobodyKnows = (c: Call) => { if (pc[c] !== 1) return; taken = { ...taken, [c]: 1 }; pc = { ...pc, [c]: 4 }; };
export const wilmaRefuses = (c: Call) => { if (pc[c] !== 1) return; pc = { ...pc, [c]: 3 }; };
export const notesHowItEnded = (c: Call) => {
  if (pc[c] !== 2 && pc[c] !== 3 && !(BROKEN_UNKNOWN_IS_NO && pc[c] === 4)) return;
  const mine = note[c]; const arrived = pc[c] === 2;
  pc = { ...pc, [c]: 9 };
  if (mine === 0) return; // a later one was sent, which settled this one's note too
  if (BROKEN_ONLY_LAST_ENDS && mine !== last()) { endUnnoted = true; return; }
  if (!arrived) { note = { ...note, [c]: 0 }; return; }
  sent = { ...sent, [c]: true };
  note = { p1: note.p1 < mine ? 0 : note.p1, p2: note.p2 < mine ? 0 : note.p2, l1: note.l1 < mine ? 0 : note.l1, l2: note.l2 < mine ? 0 : note.l2 };
};
// Without a word about an earlier one, one application reaches Wilma; and one look lets one more through
export const oneWithoutALook = () => taken.p1 + taken.p2 <= 1;
export const onePerLook = () => looked.l1 === 0 || looked.l1 !== looked.l2 || taken.l1 + taken.l2 <= 1;
// An outcome that's known isn't told as unknown later
export const knownEndsAreNoted = () => !endUnnoted;
