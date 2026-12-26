// One application for leave at a time (src/vault.ts claimLeave and
// settleLeave, called by src/leave.ts applyLeaveWith): two calls without a
// word about an earlier one, and two that name the one after which the user
// looked in Wilma. Each takes its turn, posts, and notes how it ended, if
// that's known. All on one day. A turn is named by its time, here a number.
// Unit tests: test/apply-leave.test.ts "a second application".
const BROKEN_NO_TURN = false;          // a call sends without looking at the last one
const BROKEN_LOOK_COUNTS_TWICE = false; // having looked lets every later call through
const BROKEN_UNKNOWN_IS_NO = false;    // an application that nobody knows about is taken for one that wasn't sent
const BROKEN_FORGETS_THE_ONE_BEFORE = false; // a refused one clears the note about the one before it
type Call = "p1" | "p2" | "l1" | "l2";
let pc = { p1: 0, p2: 0, l1: 0, l2: 0 }; // 0 not begun, 1 has its turn, 2 Wilma has it, 3 refused, 4 nobody knows, 9 over
let turn = { p1: 0, p2: 0, l1: 0, l2: 0 };
let last = 0; let before = 0; let turns = 0; // `last`: the noted application, 0 none
let looked = 0; let taken = { p1: 0, p2: 0, l1: 0, l2: 0 };
export const userLooksInWilma = () => { if (last === 0 || looked !== 0) return; looked = last; };
export const takesTurn = (c: Call) => {
  if (pc[c] !== 0) return;
  const named = c === "l1" || c === "l2";
  if (named && looked === 0) return;
  const free = named ? last === looked || BROKEN_LOOK_COUNTS_TWICE : last === 0 || BROKEN_NO_TURN;
  if (!free) { pc = { ...pc, [c]: 9 }; return; }
  turns = turns + 1; before = last; last = turns;
  turn = { ...turn, [c]: turns }; pc = { ...pc, [c]: 1 };
};
export const wilmaTakesIt = (c: Call) => { if (pc[c] !== 1) return; taken = { ...taken, [c]: 1 }; pc = { ...pc, [c]: 2 }; };
export const wilmaTakesItAndNobodyKnows = (c: Call) => { if (pc[c] !== 1) return; taken = { ...taken, [c]: 1 }; pc = { ...pc, [c]: 4 }; };
export const wilmaRefuses = (c: Call) => { if (pc[c] !== 1) return; pc = { ...pc, [c]: 3 }; };
export const notesHowItEnded = (c: Call) => {
  if (pc[c] !== 2 && pc[c] !== 3 && !(BROKEN_UNKNOWN_IS_NO && pc[c] === 4)) return;
  const no = pc[c] !== 2;
  pc = { ...pc, [c]: 9 };
  if (last !== turn[c]) return;
  last = no ? (BROKEN_FORGETS_THE_ONE_BEFORE ? 0 : before) : last;
  before = 0;
};
// Without a word about an earlier one, one application reaches Wilma; and each look lets one more through
export const oneWithoutALook = () => taken.p1 + taken.p2 <= 1;
export const onePerLook = () => taken.l1 + taken.l2 <= 1;
