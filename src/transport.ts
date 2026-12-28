/**
 * How the Worker reaches Wilma: one exchange per call, redirects not followed,
 * Set-Cookie handed to the client (which keeps the cookies). See
 * WilmaTransport in @wilm-ai/wilma-client/core.
 *
 * Some cities' Wilmas sit behind a Cloudflare rule that answers requests
 * reaching Cloudflare outside Finland with 403. The Worker is placed near
 * Finland (wrangler.jsonc), but Cloudflare can move it during maintenance; the
 * client would then read some 403s as "this Wilma doesn't show that" and
 * answer "no bulletins" instead of failing. So every reply's `cf-ray` (which
 * ends in the data center that handled it, e.g. "-HEL") is checked, and a
 * reply through any other data center is refused before the client sees it.
 * Wilmas not behind Cloudflare send no `cf-ray` and aren't checked.
 *
 * It's also the last place to stop a form (a message, an answer, an absence
 * report) once the assistant has given the call up: the client reads Wilma
 * again after it's told to send one. And the only place that sees Wilma's
 * answers to a form and to a two-step code themselves: the client reads a
 * logout or an error on the page after the form as "nothing was sent", and any
 * unknown answer to a code as a wrong code.
 */
import { NetworkError, wrapNetworkError, type WilmaTransport } from "@wilm-ai/wilma-client/core";
import { GivenUpError, callSignal, formSent } from "./call.js";

export class OutsideFinlandError extends Error {
  constructor(readonly colo: string) {
    super(
      `Cloudflare is running this Worker outside Finland right now (data center ${colo}), and some Wilmas refuse that. Nothing was read; try again in a few minutes.`,
    );
    this.name = "OutsideFinlandError";
  }
}

/** A NetworkError, because the library tries to log in again after any other. */
export class LoginUnclearError extends NetworkError {
  /** `status`: none when the connection was lost */
  constructor(readonly status?: number, cause?: Error) {
    super(cause?.message ?? `Wilma didn't say yes or no to the login (HTTP ${status})`, { cause });
    this.name = "LoginUnclearError";
  }
  /** An outage or a lost connection, likely short, and not Wilma asking for fewer tries */
  get outage(): boolean {
    return this.status === undefined || this.status >= 500;
  }
}

/** The data center in a `cf-ray` header ("8f1c2a-HEL" → "HEL"), or null. */
export function rayColo(ray: string | null): string | null {
  return /-([A-Z]{3})$/.exec(ray ?? "")?.[1] ?? null;
}

/** Forms are sent from a child's own pages. A login and a logout aren't: a call that's given up finishes those. */
const isForm = (method: string, url: string): boolean => method === "POST" && new URL(url).pathname.startsWith("/!");

const isCode = (method: string, url: string): boolean => method === "POST" && new URL(url).pathname === "/api/v1/accounts/me/mfa/otp/check";

const isPassword = (method: string, url: string): boolean => method === "POST" && new URL(url).pathname === "/login";

/** Wilma's yes or no to a code, as the client reads it. A maintenance page or an error is neither. */
function answersCode(text: string): boolean {
  try {
    const data = JSON.parse(text) as { payload?: { success?: unknown }; success?: unknown } | null;
    return typeof (data?.payload?.success ?? data?.success) === "boolean";
  } catch {
    return false;
  }
}

/** As the client tells that the session had ended: then Wilma didn't take the form. */
function loggedOut({ status, headers }: Response, url: string): boolean {
  if (status === 401 || status === 403) return true;
  const location = status >= 300 && status < 400 && headers.get("location");
  return !!location && /^\/login\/?$/i.test(new URL(location, url).pathname);
}

export function workersTransport(allowed: Set<string>): WilmaTransport {
  return async (req) => {
    if (isForm(req.method, req.url) && callSignal()?.aborted) throw new GivenUpError();
    const isLogin = isPassword(req.method, req.url) || isCode(req.method, req.url);
    const lost = (err: unknown): never => {
      throw isLogin ? new LoginUnclearError(undefined, wrapNetworkError(err, req.url) as Error) : err;
    };
    const resp = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body,
      signal: req.signal,
      redirect: "manual",
    }).catch(lost);
    const colo = rayColo(resp.headers.get("cf-ray"));
    if (colo && allowed.size && !allowed.has(colo)) {
      await resp.body?.cancel();
      throw new OutsideFinlandError(colo);
    }
    const sent = isForm(req.method, req.url) && formSent();
    if (sent) {
      sent.taken = !loggedOut(resp, req.url);
      sent.redirected = sent.taken && resp.status >= 300 && resp.status < 400;
    }
    if (isForm(req.method, req.url) && (resp.status === 307 || resp.status === 308) && !loggedOut(resp, req.url)) {
      // The client would follow these by sending the form again, up to ten times
      await resp.body?.cancel();
      throw new Error(`Wilma answered HTTP ${resp.status} and asked for the form to be sent again`);
    }
    if ((resp.status === 429 || resp.status >= 500) && isLogin) {
      await resp.body?.cancel();
      throw new LoginUnclearError(resp.status);
    }
    let body: string | typeof resp.body = resp.body;
    if (isCode(req.method, req.url)) {
      body = await resp.text().catch(lost);
      if (!answersCode(body)) throw new LoginUnclearError(resp.status);
    }
    return {
      status: resp.status,
      headers: resp.headers,
      setCookies: resp.headers.getSetCookie(),
      body,
    };
  };
}

/** This kind of error in an error's cause chain (the client wraps transport errors). */
function inChain<T>(err: unknown, kind: new (...args: never[]) => T): T | null {
  for (let e = err, depth = 0; e && depth < 6; depth++) {
    if (e instanceof kind) return e;
    e = (e as { cause?: unknown }).cause;
  }
  return null;
}

export const outsideFinland = (err: unknown): OutsideFinlandError | null => inChain(err, OutsideFinlandError);
export const loginUnclear = (err: unknown): LoginUnclearError | null => inChain(err, LoginUnclearError);
