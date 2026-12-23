// Wilma logins from the sign-in pages (src/vault.ts reserveWilmaLogin, one at
// a time by serial()), reserved before each login: 5 per sign-in, 5 per
// one-time link across its sign-ins, 10 for the server. Real numbers. Each
// count starts at its first login and lasts LIFE (15 minutes), as long as a
// link does: a link's count never starts over while the link lives, so the
// sixth login can be refused without using up the link (sign-in-link.ts).
// Sign-ins t1 and t2 opened link 1 and t4 link 2, both made at time 0; t3 is
// on /authorize. Test: test/vault.test.ts "keeps a link's 5 logins used".
const BROKEN_NO_SERVER_LIMIT = false;  // the server-wide 10 not checked
const BROKEN_NO_SIGNIN_LIMIT = false;  // the 5 per sign-in not checked
const BROKEN_NO_LINK_LIMIT = false;    // the 5 per link not checked
const BROKEN_SHORT_LINK_COUNT = false; // a link's count ends before the link does
const MAXA = 5; const MAXALL = 10; const LIFE = 2; const MAXT = 3;
type Tx = "t1" | "t2" | "t3" | "t4";
type Count = { n: number; exp: number };
const linkOf = (t: Tx): number => (t === "t1" || t === "t2" ? 1 : t === "t4" ? 2 : 0);
let now = 0;
let perTx = { t1: { n: 0, exp: 0 }, t2: { n: 0, exp: 0 }, t3: { n: 0, exp: 0 }, t4: { n: 0, exp: 0 } };
let link1 = { n: 0, exp: 0 }; let link2 = { n: 0, exp: 0 }; let all = { n: 0, exp: 0 };
let made = { l1: 0, l2: 0 }; // every login made with each link, over its whole life
const current = (c: Count, life: number): Count => (c.exp > now ? c : { n: 0, exp: now + life });
export const tick = () => { if (now >= MAXT) return; now += 1; };
export const reserve = (t: Tx) => {
  const l = linkOf(t);
  if (l !== 0 && now >= LIFE) return; // peekLinkNonce: the link has expired
  const tc = current(perTx[t], LIFE);
  const lc = current(l === 2 ? link2 : link1, BROKEN_SHORT_LINK_COUNT ? 1 : LIFE);
  const ac = current(all, LIFE);
  if (!BROKEN_NO_SIGNIN_LIMIT && tc.n >= MAXA) return;
  if (!BROKEN_NO_LINK_LIMIT && l !== 0 && lc.n >= MAXA) return;
  if (!BROKEN_NO_SERVER_LIMIT && ac.n >= MAXALL) return;
  perTx = { ...perTx, [t]: { n: tc.n + 1, exp: tc.exp } };
  if (l === 1) { link1 = { n: lc.n + 1, exp: lc.exp }; made = { ...made, l1: made.l1 + 1 }; }
  if (l === 2) { link2 = { n: lc.n + 1, exp: lc.exp }; made = { ...made, l2: made.l2 + 1 }; }
  all = { n: ac.n + 1, exp: ac.exp };
};
export const perSignInAtMost5 = () => perTx.t1.n <= MAXA && perTx.t2.n <= MAXA && perTx.t3.n <= MAXA && perTx.t4.n <= MAXA;
export const perLinkAtMost5 = () => made.l1 <= MAXA && made.l2 <= MAXA;
export const serverAtMost10 = () => all.n <= MAXALL;
