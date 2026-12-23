/** Serves a fake Wilma to the local command, which test/support/no-internet.mjs sends here for every address. */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { buffer } from "node:stream/consumers";

export async function startFakeInternet(answer: (request: Request) => Promise<Response>) {
  const server = createServer(async (req, res) => {
    // From fetch: "/<origin>/path". From node:http: the site's own path, and its name in Host
    const [, origin, path] = /^\/(https?%3A[^/]+)(\/.*)$/.exec(req.url ?? "") ?? [, encodeURIComponent(`https://${req.headers.host}`), req.url];
    const { host: _host, connection: _connection, ...headers } = req.headers;
    const body = await buffer(req);
    const response = await answer(
      new Request(decodeURIComponent(origin!) + path, {
        method: req.method,
        headers: Object.entries(headers).map(([name, value]) => [name, String(value)] as [string, string]),
        ...(body.length && { body: new Uint8Array(body) }),
      }),
    );
    const out: Record<string, string | string[]> = Object.fromEntries(response.headers);
    const cookies = response.headers.getSetCookie();
    if (cookies.length) out["set-cookie"] = cookies;
    res.writeHead(response.status, out).end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}
