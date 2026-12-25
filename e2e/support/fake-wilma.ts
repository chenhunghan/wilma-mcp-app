/**
 * A fake Wilma for the server's outbound requests (Miniflare's
 * outboundService, or ./fake-internet.ts for the local command). It answers
 * what @wilm-ai/wilma-client/core asks for at login, in the same shapes: the
 * login page's hidden fields, GET /token, POST /login, the two-step page and
 * its OTP check. The school's own pages are in ./fake-school.ts.
 */
import { FILES_HOST, FakeSchool } from "./fake-school.js";

export interface FakeAccount {
  username: string;
  password: string;
  /** Set: the account has two-step verification and this is the right code */
  otp?: string;
  /** Instead of `otp`: checks a code that was made from the account's setup key */
  takesCode?: (otp: string) => Promise<boolean>;
}

export const WILMA_HOST = "helsinki.inschool.fi";

export class FakeWilma {
  /** Every request the server made, for assertions */
  readonly requests: { method: string; host: string; path: string; headers: Record<string, string> }[] = [];
  readonly school = new FakeSchool();
  /** Set: each answer waits for it */
  held?: Promise<void>;
  /** Logins Wilma accepted: the password step and, for two-step accounts, the code */
  readonly accepted: { username: string; password: string; otp?: string }[] = [];
  private holds = new Map<string, { arrive: () => void; released: Promise<void> }>();
  private tokens = new Set<string>();
  /** Session id → state: "mfa" until the code is checked, then "active" */
  private sessions = new Map<string, { state: "mfa" | "active"; username: string; formkey?: string }>();
  private serial = 0;

  constructor(private accounts: FakeAccount[]) {}

  /** Requests to anything other than this Wilma and the site its bulletins link to */
  get strayRequests() {
    return this.requests.filter((r) => r.host !== WILMA_HOST && r.host !== FILES_HOST);
  }

  /** The sessions Wilma accepts */
  get live(): string[] {
    return [...this.sessions].filter(([, s]) => s.state === "active").map(([sid]) => sid);
  }

  /** The next such request ("POST /login") is answered only when the test says so. */
  readonly hold = (route: string): { arrived: Promise<void>; go: () => void } => {
    let go!: () => void;
    const released = new Promise<void>((resolve) => (go = resolve));
    const arrived = new Promise<void>((arrive) => this.holds.set(route, { arrive, released }));
    return { arrived, go };
  };

  /** How often a password was tried, right or wrong */
  get passwordsTried(): number {
    return this.requests.filter((r) => r.method === "POST" && r.path === "/login").length;
  }

  changePassword(username: string, password: string): void {
    this.accounts = this.accounts.map((a) => (a.username === username ? { ...a, password } : a));
  }

  /** Ends every session, as Wilma does when the account logs in somewhere else */
  endSessions(): void {
    this.sessions.clear();
  }

  /** Wilma allows one session per account: a login ends the account's others */
  private loggedIn(sid: string, { username, password }: FakeAccount, otp?: string): void {
    for (const [other, s] of this.sessions) if (s.username === username) this.sessions.delete(other);
    this.sessions.set(sid, { state: "active", username });
    this.accepted.push({ username, password, ...(otp && { otp }) });
  }

  readonly fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    this.requests.push({ method: request.method, host: url.host, path: url.pathname + url.search, headers: Object.fromEntries(request.headers) });
    const route = `${request.method} ${url.pathname}`;
    const hold = this.holds.get(route);
    this.holds.delete(route);
    hold?.arrive();
    await (hold?.released ?? this.held);
    if (url.host === FILES_HOST) return FakeSchool.files(request);
    if (url.host !== WILMA_HOST) return new Response("Not the fake Wilma", { status: 502 });
    const sid = /(?:^|;\s*)Wilma2SID=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1];
    const session = sid ? this.sessions.get(sid) : undefined;

    switch (route) {
      case "GET /login":
        // SESSIONID empty: the client then asks GET /token for it, as with today's Wilma
        return html(`<form action="/login" method="post">
<input type="hidden" name="returnpath" value="">
<input type="text" name="Login" value="">
<input type="password" name="Password" value="">
<input type="hidden" name="SESSIONID" value="">
<input type="submit" name="submit" value="Kirjaudu sisään">
</form>`);

      case "GET /token": {
        const token = `login-${++this.serial}`;
        this.tokens.add(token);
        return Response.json({ Wilma2LoginID: token, ApiVersion: 19 });
      }

      case "POST /login": {
        const form = new URLSearchParams(await request.text());
        const token = form.get("SESSIONID") ?? "";
        if (!this.tokens.delete(token)) return redirect("/?loginfailed");
        const account = this.accounts.find(
          (a) => a.username === form.get("Login") && a.password === form.get("Password"),
        );
        if (!account) return redirect("/?loginfailed");
        const sid = `sid-${++this.serial}`;
        if (account.otp || account.takesCode) {
          this.sessions.set(sid, { state: "mfa", username: account.username, formkey: `fk-${++this.serial}` });
          return redirect("/mfa", sid);
        }
        this.loggedIn(sid, account);
        return redirect("/", sid);
      }

      case "GET /mfa":
        if (session?.state !== "mfa") return redirect("/login");
        return html(`<form><input type="hidden" name="formkey" id="mfa-formkey" value="${session.formkey}">
<input name="otp" inputmode="numeric"></form>`);

      case "POST /api/v1/accounts/me/mfa/otp/check": {
        const form = new URLSearchParams(await request.text());
        if (session?.state !== "mfa" || form.get("formkey") !== session.formkey) {
          return Response.json({ statusCode: 403, payload: { success: false } }, { status: 403 });
        }
        const { otp = "" } = JSON.parse(form.get("payload") ?? "{}") as { otp?: string };
        const account = this.accounts.find((a) => a.username === session.username)!;
        if (!(account.takesCode ? await account.takesCode(otp) : otp === account.otp)) return Response.json({ statusCode: 200, payload: { success: false } });
        this.loggedIn(sid!, account, otp);
        return Response.json({ statusCode: 200, payload: { success: true } });
      }

      case "POST /logout":
        for (const [sid, s] of this.sessions) if (s === session) this.sessions.delete(sid);
        return redirect("/login");

      default:
        if (session?.state !== "active") {
          return url.pathname.startsWith("/api/") ? Response.json({ statusCode: 401 }, { status: 401 }) : redirect("/login");
        }
        return (await this.school.page(request)) ?? new Response("Not found", { status: 404 });
    }
  };
}

function html(body: string): Response {
  return new Response(`<!doctype html><html><body>${body}</body></html>`, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/** Wilma answers its form posts with 303s; a session cookie comes with a login */
function redirect(location: string, sid?: string): Response {
  const headers = new Headers({ Location: `https://${WILMA_HOST}${location}` });
  if (sid) headers.append("Set-Cookie", `Wilma2SID=${sid}; Path=/; Secure; HttpOnly`);
  return new Response(null, { status: 303, headers });
}
