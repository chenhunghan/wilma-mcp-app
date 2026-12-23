/**
 * Files that school bulletins link to on other sites. Cloudflare keeps the
 * deployed server off private addresses; from this computer a link could reach
 * the home router, other devices, or programs that listen on this computer
 * only. So every connection, also after a redirect, goes to an address that was
 * just looked up and is public. The lookup is the connection's own: asking DNS
 * twice could give two answers.
 */
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { networkInterfaces } from "node:os";
import { Readable, pipeline } from "node:stream";
import { createBrotliDecompress, createGunzip } from "node:zlib";
import { DOWNLOAD_TIMEOUT_MS } from "@wilm-ai/wilma-client/core";

/** As fetch() follows them */
const MAX_REDIRECTS = 20;

/** IPv4 addresses, also as they're reached through NAT64 */
function add4(list: BlockList, address: string, bits: number): void {
  list.addSubnet(address, bits, "ipv4");
  list.addSubnet(`64:ff9b::${address}`, 96 + bits, "ipv6");
}

// IANA's special-purpose registries: everything that isn't an ordinary address on the internet
const closed = new BlockList();
for (const range of [
  "0.0.0.0/8", // this network
  "10.0.0.0/8", // private
  "100.64.0.0/10", // carrier-grade NAT
  "127.0.0.0/8", // this computer
  "169.254.0.0/16", // link-local
  "172.16.0.0/12", // private
  "192.0.0.0/24", // protocol assignments
  "192.0.2.0/24", // documentation
  "192.88.99.0/24", // old 6to4 relays
  "192.168.0.0/16", // private
  "198.18.0.0/15", // benchmarking
  "198.51.100.0/24", // documentation
  "203.0.113.0/24", // documentation
  "224.0.0.0/4", // multicast
  "240.0.0.0/4", // reserved, broadcast
]) {
  const [address, bits] = range.split("/");
  add4(closed, address, Number(bits));
}
closed.addSubnet("2001::", 23, "ipv6"); // protocol assignments, Teredo
closed.addSubnet("2001:db8::", 32, "ipv6"); // documentation
closed.addSubnet("2002::", 16, "ipv6"); // 6to4
closed.addSubnet("3fff::", 20, "ipv6"); // documentation

// Of IPv6 only these are on the internet. So loopback, unique local, link-local, multicast and IPv4-mapped addresses aren't
const open6 = new BlockList();
open6.addSubnet("2000::", 3, "ipv6");
open6.addSubnet("64:ff9b::", 96, "ipv6"); // NAT64: how an IPv6-only network reaches IPv4 sites

/** This computer and its neighbours: with IPv6 they often have public addresses, which only the router's firewall protects. */
function ownNetworks(): BlockList {
  const own = new BlockList();
  for (const { address, cidr, family } of Object.values(networkInterfaces()).flatMap((i) => i ?? [])) {
    const bits = cidr?.split("/")[1];
    if (family === "IPv4") add4(own, address, Number(bits ?? 32));
    else own.addSubnet(address, Number(bits ?? 128), "ipv6");
  }
  return own;
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !closed.check(address, "ipv4") && !ownNetworks().check(address, "ipv4");
  return family === 6 && open6.check(address, "ipv6") && !closed.check(address, "ipv6") && !ownNetworks().check(address, "ipv6");
}

interface Network {
  lookup: (host: string, options: { all: true }, done: (err: Error | null, found: LookupAddress[]) => void) => void;
  isPublic: (address: string) => boolean;
  timeoutMs: number;
}

const INTERNET: Network = { lookup: dnsLookup, isPublic: isPublicAddress, timeoutMs: DOWNLOAD_TIMEOUT_MS };

/** `network` is for tests. */
export async function fetchPublic(url: URL, network: Partial<Network> = {}): Promise<Response> {
  let at = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const answer = await connect(at, { ...INTERNET, ...network });
    const status = answer.statusCode ?? 0;
    const location = [301, 302, 303, 307, 308].includes(status) && answer.headers.location;
    if (!location) return toResponse(answer, status);
    answer.destroy();
    // Browsers read it as UTF-8, Node as Latin-1: "Kevät.pdf" would become another file
    at = new URL(Buffer.from(location, "latin1").toString(), at);
  }
  throw new Error("The linked site redirected too many times");
}

function connect(url: URL, { lookup, isPublic, timeoutMs }: Network): Promise<IncomingMessage> {
  const refused = () => new Error(`${url.host} isn't a public website, so this server doesn't open the link`);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw refused();
  // An address instead of a name is connected to without a lookup
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !isPublic(host)) throw refused();
  const guarded: LookupFunction = (name, options, done) =>
    lookup(name, { ...options, all: true }, (err, found) => {
      if (err) return done(err, "", 0);
      if (!found.length || !found.every((a) => isPublic(a.address))) return done(refused(), "", 0);
      if (options.all) return done(null, found);
      done(null, found[0].address, found[0].family);
    });
  return new Promise((resolve, reject) => {
    // A connection of its own (agent: false): a kept one was looked up earlier
    const options = { agent: false, lookup: guarded, timeout: timeoutMs, headers: { Accept: "*/*", "Accept-Encoding": "identity" } };
    const request = (url.protocol === "https:" ? httpsRequest : httpRequest)(url.href, options, resolve);
    request.on("timeout", () => request.destroy(new Error(`${url.host} didn't answer in time`)));
    request.on("error", reject);
    // Without an answer or an error, as when the site switches to another protocol. After an answer it changes nothing.
    request.on("close", () => reject(new Error(`${url.host} ended the connection without an answer`)));
    request.end();
  });
}

function toResponse(answer: IncomingMessage, status: number): Response {
  const headers = new Headers();
  for (let i = 0; i < answer.rawHeaders.length; i += 2) headers.append(answer.rawHeaders[i], answer.rawHeaders[i + 1]);
  const empty = status === 204 || status === 205 || status === 304;
  if (empty) answer.resume();
  return new Response(empty ? null : (Readable.toWeb(unpacked(answer)) as unknown as ReadableStream<Uint8Array>), { status, headers });
}

/** Some sites pack files though they're asked not to. These two are what fetch() unpacks on Cloudflare. */
function unpacked(answer: IncomingMessage): Readable {
  const packed = answer.headers["content-encoding"];
  const unpack = packed === "gzip" ? createGunzip() : packed === "br" ? createBrotliDecompress() : null;
  // Either end that stops, stops the other
  return unpack ? pipeline(answer, unpack, () => undefined) : answer;
}
