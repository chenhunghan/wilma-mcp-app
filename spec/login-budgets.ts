// Wilma logins from the sign-in pages (src/vault.ts reserveWilmaLogin, one at
// a time by serial()), reserved before each login: 5 per sign-in, 5 per
// one-time link across its sign-ins, 10 for the server. Real numbers.
const BROKEN_NO_SERVER_LIMIT = false; // the server-wide 10 not checked
const BROKEN_NO_SIGNIN_LIMIT = false; // the 5 per sign-in not checked
const BROKEN_NO_LINK_LIMIT = false;   // the 5 per link not checked
const MAXA = 5; const MAXALL = 10;
type Tx = "t1" | "t2" | "t3" | "t4";
const linkOf = (t: Tx): number => (t === "t1" || t === "t2" ? 1 : t === "t4" ? 2 : 0);
let perTx = { t1: 0, t2: 0, t3: 0, t4: 0 }; let perLink = { l1: 0, l2: 0 };
let all = 0; let granted = 0;
export const reserve = (t: Tx) => {
  const l = linkOf(t);
  const lc = l === 1 ? perLink.l1 : l === 2 ? perLink.l2 : 0;
  if (!BROKEN_NO_SIGNIN_LIMIT && perTx[t] >= MAXA) return;
  if (!BROKEN_NO_LINK_LIMIT && l !== 0 && lc >= MAXA) return;
  if (!BROKEN_NO_SERVER_LIMIT && all >= MAXALL) return;
  perTx = { ...perTx, [t]: perTx[t] + 1 };
  if (l === 1) perLink = { ...perLink, l1: perLink.l1 + 1 };
  if (l === 2) perLink = { ...perLink, l2: perLink.l2 + 1 };
  all += 1; granted += 1;
};
export const perSignInAtMost5 = () => perTx.t1 <= MAXA && perTx.t2 <= MAXA && perTx.t3 <= MAXA && perTx.t4 <= MAXA;
export const perLinkAtMost5 = () => perLink.l1 <= MAXA && perLink.l2 <= MAXA;
export const serverAtMost10 = () => granted <= MAXALL && all <= MAXALL;
