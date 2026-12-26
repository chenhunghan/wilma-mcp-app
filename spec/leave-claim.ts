// One application for leave at a time (src/vault.ts claimLeave and
// settleLeave, called by src/leave.ts applyLeaveWith): two calls without a
// word about an earlier one, and two that each name the last one that was
// noted when the user looked in Wilma. Each takes its turn, posts, and notes
// how it ended, if that's known. Once, the login may be forgotten, and the
// notes with it. All on one day, for one child. A look names a turn by its
// time, here a number that begins again after Forget: in one second, two can
// have the same. A call ends its own turn, named by an id. Unit tests:
// test/apply-leave.test.ts "a second application".
const BROKEN_NO_TURN = false;           // a call sends without looking at the last one
const BROKEN_LOOK_COUNTS_TWICE = false; // having looked lets every later call through
const BROKEN_UNKNOWN_IS_NO = false;     // an application that nobody knows about is taken for one that wasn't sent
const BROKEN_KEEPS_ONE_BEFORE = false;  // a new turn keeps only the last note, not those before it
const BROKEN_ONLY_LAST_ENDS = false;    // how an earlier one ended isn't noted once a later one has its turn
const BROKEN_ENDS_BY_TIME = false;      // a call ends the turn that has its time, which may be another's since Forget
type Call = "p1" | "p2" | "l1" | "l2"; type Looked = "l1" | "l2";
let pc = { p1: 0, p2: 0, l1: 0, l2: 0 }; // 0 not begun, 1 has its turn, 2 Wilma has it, 3 refused, 4 nobody knows, 9 over
let note = { p1: 0, p2: 0, l1: 0, l2: 0 }; // the turn that the vault keeps, 0 none
let sent = { p1: false, p2: false, l1: false, l2: false }; // noted as sent
let turns = 0;
let looked = { l1: 0, l2: 0 }; // the turn that the call names
let taken = { p1: 0, p2: 0, l1: 0, l2: 0 };
let endUnnoted = false;
let forgotten = false;
let old = { p1: false, p2: false, l1: false, l2: false }; // began before Forget
let time = { p1: 0, p2: 0, l1: 0, l2: 0 }; // when the call's own turn began
const larger = (a: number, b: number): number => (a > b ? a : b);
const last = (): number => larger(larger(note.p1, note.p2), larger(note.l1, note.l2));
const keep = (n: number): number => (BROKEN_KEEPS_ONE_BEFORE && n !== last() ? 0 : n);
export const userLooksInWilma = (c: Looked) => { if (last() === 0 || looked[c] !== 0) return; looked = { ...looked, [c]: last() }; };
const begun = (c: Call): boolean => pc[c] !== 0;
export const loginIsForgotten = () => {
  if (forgotten) return;
  forgotten = true;
  old = { p1: begun("p1"), p2: begun("p2"), l1: begun("l1"), l2: begun("l2") };
  note = { p1: 0, p2: 0, l1: 0, l2: 0 };
  sent = { p1: false, p2: false, l1: false, l2: false };
  // What came before belongs to the login that's gone; a look takes longer than a second
  taken = { p1: 0, p2: 0, l1: 0, l2: 0 };
  looked = { l1: 0, l2: 0 };
  turns = 0;
};
const begins = (c: Call) => {
  const kept = { p1: keep(note.p1), p2: keep(note.p2), l1: keep(note.l1), l2: keep(note.l2) };
  turns = turns + 1;
  note = { ...kept, [c]: turns };
  time = { ...time, [c]: turns };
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
export const wilmaTakesIt = (c: Call) => { if (pc[c] !== 1) return; taken = { ...taken, [c]: old[c] ? 0 : 1 }; pc = { ...pc, [c]: 2 }; };
export const wilmaTakesItAndNobodyKnows = (c: Call) => { if (pc[c] !== 1) return; taken = { ...taken, [c]: old[c] ? 0 : 1 }; pc = { ...pc, [c]: 4 }; };
export const wilmaRefuses = (c: Call) => { if (pc[c] !== 1) return; pc = { ...pc, [c]: 3 }; };
export const notesHowItEnded = (c: Call) => {
  if (pc[c] !== 2 && pc[c] !== 3 && !(BROKEN_UNKNOWN_IS_NO && pc[c] === 4)) return;
  const mine = note[c]; const arrived = pc[c] === 2;
  pc = { ...pc, [c]: 9 };
  if (BROKEN_ENDS_BY_TIME && mine === 0) {
    const same = (d: Call): number => (note[d] === time[c] ? 0 : note[d]);
    if (!arrived) note = { p1: same("p1"), p2: same("p2"), l1: same("l1"), l2: same("l2") };
    return;
  }
  if (mine === 0) return; // a later one was sent, or the login was forgotten: its note is gone
  if (BROKEN_ONLY_LAST_ENDS && mine !== last()) { endUnnoted = true; return; }
  if (!arrived) { note = { ...note, [c]: 0 }; return; }
  sent = { ...sent, [c]: true };
  note = { p1: note.p1 < mine ? 0 : note.p1, p2: note.p2 < mine ? 0 : note.p2, l1: note.l1 < mine ? 0 : note.l1, l2: note.l2 < mine ? 0 : note.l2 };
};
// Without a word about an earlier one, one application reaches Wilma; and one look lets one more through
export const oneWithoutALook = () => taken.p1 + taken.p2 <= 1;
export const onePerLook = () => looked.l1 === 0 || looked.l1 !== looked.l2 || taken.l1 + taken.l2 <= 1;
// While one may be on its way, or nobody knows, a note holds the next one back
const open = (c: Call): boolean => !old[c] && (pc[c] === 1 || pc[c] === 4);
export const openOnesAreNoted = () => last() !== 0 || !(open("p1") || open("p2") || open("l1") || open("l2"));
// An outcome that's known isn't told as unknown later
export const knownEndsAreNoted = () => !endUnnoted;
