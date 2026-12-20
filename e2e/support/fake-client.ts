/**
 * A chat app's side of OAuth, local: its callback (the redirect_uri) answers
 * with another redirect to a page on a second origin, as Muse's callback at
 * agent.meta.ai does. That second hop is what Chrome checked against the
 * sign-in page's form-action when the Worker redirected after a form post.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeClient {
  /** The redirect_uri: on `localhost`, a different site from the Worker's 127.0.0.1 */
  redirectUri: string;
  /** Where the callback sends the browser on: a second origin */
  appOrigin: string;
  /** Every query the callback received */
  callbacks: URLSearchParams[];
  close(): Promise<void>;
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return (server.address() as AddressInfo).port;
}

export async function startFakeClient(): Promise<FakeClient> {
  const callbacks: URLSearchParams[] = [];
  const app = createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><title>Chat app</title><h1>Back in the chat app</h1>`);
  });
  const appOrigin = `http://127.0.0.1:${await listen(app)}`;
  const callback = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== "/oauth/callback") {
      res.writeHead(404).end();
      return;
    }
    callbacks.push(url.searchParams);
    res.writeHead(302, { Location: `${appOrigin}/chat?connected=1` }).end();
  });
  const redirectUri = `http://localhost:${await listen(callback)}/oauth/callback`;
  return {
    redirectUri,
    appOrigin,
    callbacks,
    close: async () => {
      await Promise.all([app, callback].map((s) => new Promise((done) => s.close(done))));
    },
  };
}
