// Wilma logins from the sign-in pages (src/vault.ts reserveWilmaLogin, one at
// a time by serial()), reserved before each login: 5 per sign-in, 5 per
// one-time link across its sign-ins, 10 for the server. Real numbers. A login
// counts for 15 minutes (two ticks), as long as a link lives: a link's logins
// all still count when it ends, so the sixth can be refused without using up
// the link (sign-in-link.ts). Sign-ins t1 and t2 opened link 1 and t4 link 2,
// both made at time 0; t3 is on /authorize. Tests: test/vault.test.ts "holds
// the limit over any 15 minutes", "keeps a link's 5 logins used".
const BROKEN_NO_SERVER_LIMIT = false;  // the server-wide 10 not checked
const BROKEN_NO_SIGNIN_LIMIT = false;  // the 5 per sign-in not checked
const BROKEN_NO_LINK_LIMIT = false;    // the 5 per link not checked
const BROKEN_SHORT_LINK_COUNT = false; // a link's logins stop counting before the link ends
const BROKEN_STARTS_ANEW = false;      // 15 minutes after the first login, those since are forgotten too
const MAXA = 5; const MAXALL = 10; const LIFE = 2; const MAXT = 3;
type Tx = "t1" | "t2" | "t3" | "t4";
type Count = { before: number; now: number }; // the logins that count, made a tick ago and in this one
const linkOf = (t: Tx): number => (t === "t1" || t === "t2" ? 1 : t === "t4" ? 2 : 0);
const sum = (c: Count): number => c.before + c.now;
const more = (c: Count): Count => ({ before: c.before, now: c.now + 1 });
const later = (c: Count): Count => ({ before: c.now, now: 0 });
const kept = (c: Count): Count => (BROKEN_STARTS_ANEW && c.before > 0 ? { before: 0, now: 0 } : later(c));
const keptForLink = (c: Count): Count => (BROKEN_SHORT_LINK_COUNT ? { before: 0, now: 0 } : kept(c));
let now = 0;
let perTx = { t1: { before: 0, now: 0 }, t2: { before: 0, now: 0 }, t3: { before: 0, now: 0 }, t4: { before: 0, now: 0 } };
let link1 = { before: 0, now: 0 }; let link2 = { before: 0, now: 0 }; let all = { before: 0, now: 0 };
let madeWith = { l1: 0, l2: 0 };                             // every login made with each link, over its whole life
let made3 = { before: 0, now: 0 }; let made = { before: 0, now: 0 }; // the logins there really were: t3's, and all
export const tick = () => {
  if (now >= MAXT) return;
  now += 1;
  perTx = { t1: kept(perTx.t1), t2: kept(perTx.t2), t3: kept(perTx.t3), t4: kept(perTx.t4) };
  link1 = keptForLink(link1); link2 = keptForLink(link2); all = kept(all);
  made3 = later(made3); made = later(made);
};
export const reserve = (t: Tx) => {
  const l = linkOf(t);
  if (l !== 0 && now >= LIFE) return; // peekLinkNonce: the link has expired
  if (!BROKEN_NO_SIGNIN_LIMIT && sum(perTx[t]) >= MAXA) return;
  if (!BROKEN_NO_LINK_LIMIT && l !== 0 && sum(l === 2 ? link2 : link1) >= MAXA) return;
  if (!BROKEN_NO_SERVER_LIMIT && sum(all) >= MAXALL) return;
  perTx = { ...perTx, [t]: more(perTx[t]) };
  if (l === 1) { link1 = more(link1); madeWith = { ...madeWith, l1: madeWith.l1 + 1 }; }
  if (l === 2) { link2 = more(link2); madeWith = { ...madeWith, l2: madeWith.l2 + 1 }; }
  if (l === 0) made3 = more(made3);
  all = more(all); made = more(made);
};
export const perSignInAtMost5 = () => sum(made3) <= MAXA && sum(perTx.t1) <= MAXA && sum(perTx.t2) <= MAXA && sum(perTx.t4) <= MAXA;
export const perLinkAtMost5 = () => madeWith.l1 <= MAXA && madeWith.l2 <= MAXA;
export const serverAtMost10 = () => sum(made) <= MAXALL;
