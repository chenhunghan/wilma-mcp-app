/**
 * Loaded into the built command by the tests (NODE_OPTIONS), so that nothing
 * it asks for leaves this computer. With FAKE_INTERNET (an address on
 * 127.0.0.1) a stand-in answers instead; without it every request fails.
 * Notes the server's process ids in SERVER_PIDS.
 */
import dns from "node:dns";
import { appendFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";

const fake = process.env.FAKE_INTERNET ? new URL(process.env.FAKE_INTERNET) : null;
if (process.env.SERVER_PIDS && process.argv[2] === "serve") appendFileSync(process.env.SERVER_PIDS, `${process.pid}\n`);
const refuse = () => new Error("The tests keep this command off the internet");

// Node's own fetch, with only the last step replaced: which address it connects to
const realFetch = globalThis.fetch;
const route = {
  dispatch(options, handler) {
    const agent = globalThis[Symbol.for("undici.globalDispatcher.2")] ?? globalThis[Symbol.for("undici.globalDispatcher.1")];
    return agent.dispatch({ ...options, origin: fake.origin, path: `/${encodeURIComponent(options.origin)}${options.path}` }, handler);
  },
};
globalThis.fetch = async (input, init) => {
  if (!fake) throw refuse();
  return realFetch(input, { ...init, dispatcher: route });
};

// node:http and node:https look the name up themselves, then connect to the stand-in
dns.lookup = (host, options, done) => {
  // The server's own pages listen on an address, not a name
  if (!fake && !net.isIP(host)) return done(refuse());
  const address = net.isIP(host) ? host : host.startsWith("router.") ? "192.168.1.1" : "93.184.215.14";
  options.all ? done(null, [{ address, family: 4 }]) : done(null, address, 4);
};
for (const { Agent } of [http, https]) {
  Agent.prototype.createConnection = (options, done) => {
    const connect = () => done(null, net.connect({ host: fake.hostname, port: Number(fake.port) }));
    if (!fake) done(refuse());
    else if (net.isIP(options.host)) connect();
    else options.lookup(options.host, { all: true }, (err) => (err ? done(err) : connect()));
  };
}
syncBuiltinESMExports();
