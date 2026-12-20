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
 */
import type { WilmaTransport } from "@wilm-ai/wilma-client/core";

export class OutsideFinlandError extends Error {
  constructor(readonly colo: string) {
    super(
      `Cloudflare is running this Worker outside Finland right now (data center ${colo}), and some Wilmas refuse that. Nothing was read; try again in a few minutes.`,
    );
    this.name = "OutsideFinlandError";
  }
}

/** The data center in a `cf-ray` header ("8f1c2a-HEL" → "HEL"), or null. */
export function rayColo(ray: string | null): string | null {
  return /-([A-Z]{3})$/.exec(ray ?? "")?.[1] ?? null;
}

export function workersTransport(allowed: Set<string>): WilmaTransport {
  return async (req) => {
    const resp = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body,
      signal: req.signal,
      redirect: "manual",
    });
    const colo = rayColo(resp.headers.get("cf-ray"));
    if (colo && allowed.size && !allowed.has(colo)) {
      await resp.body?.cancel();
      throw new OutsideFinlandError(colo);
    }
    return {
      status: resp.status,
      headers: resp.headers,
      setCookies: resp.headers.getSetCookie(),
      body: resp.body,
    };
  };
}

/** The OutsideFinlandError in an error's cause chain (the client wraps transport errors). */
export function outsideFinland(err: unknown): OutsideFinlandError | null {
  for (let e = err, depth = 0; e && depth < 6; depth++) {
    if (e instanceof OutsideFinlandError) return e;
    e = (e as { cause?: unknown }).cause;
  }
  return null;
}
