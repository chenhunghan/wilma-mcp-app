import { createServer, type RequestListener, type Server } from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import * as os from "node:os";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchPublic, isPublicAddress } from "../../src/local/public-fetch.js";
import { readResponseCapped } from "../../src/vendor/wilmai/downloads.js";

vi.mock("node:os", async (original) => ({ ...(await original<typeof os>()), networkInterfaces: vi.fn(() => ({})) }));

describe("addresses a bulletin's link may lead to", () => {
  it.each([
    "0.0.0.0", "0.1.2.3", "10.0.0.1", "10.255.255.255", "100.64.0.1", "100.127.255.255", "127.0.0.1", "127.8.8.8", "169.254.169.254",
    "172.16.0.1", "172.31.255.255", "192.0.0.1", "192.0.2.1", "192.88.99.1", "192.168.0.1", "192.168.255.255", "198.18.0.1", "198.19.255.255",
    "198.51.100.1", "203.0.113.1", "224.0.0.251", "239.255.255.250", "240.0.0.1", "255.255.255.255",
  ])("not %s, nor through IPv6", (address) => {
    expect(isPublicAddress(address)).toBe(false);
    // IPv4-mapped, IPv4-compatible, NAT64 (general and local use) and 6to4
    const hex = address.split(".").map((n) => Number(n).toString(16).padStart(2, "0"));
    for (const form of [`::ffff:${address}`, `::${address}`, `64:ff9b::${address}`, `64:ff9b:1::${address}`, `2002:${hex[0]}${hex[1]}:${hex[2]}${hex[3]}::1`]) {
      expect(isPublicAddress(form), form).toBe(false);
    }
  });

  it.each([
    "::", "::1", "::ffff:8.8.8.8", "100::1", "2001::1", "2001:db8::1", "2002:808:808::1", "3fff::1", "5f00::1", "fc00::1", "fd12:3456::1", "fe80::1", "fe80::1%en0", "fec0::1", "ff02::1",
    "", "localhost", "1.2.3", "1.2.3.4.5",
  ])("not %s", (address) => expect(isPublicAddress(address)).toBe(false));

  it.each(["1.1.1.1", "9.255.255.255", "11.0.0.1", "100.63.255.255", "100.128.0.1", "172.15.0.1", "172.32.0.1", "192.167.1.1", "223.255.255.255", "2001:4860:4860::8888", "2a00:1190::1", "64:ff9b::8.8.8.8"])(
    "but %s",
    (address) => expect(isPublicAddress(address)).toBe(true),
  );

  it("not this computer's own network, though its addresses may be public ones", () => {
    const own = { netmask: "", mac: "", internal: false };
    vi.mocked(os.networkInterfaces).mockReturnValue({
      en0: [
        { ...own, address: "85.76.1.20", cidr: "85.76.1.20/24", family: "IPv4" },
        { ...own, address: "2001:14ba:1:2::20", cidr: "2001:14ba:1:2::20/64", family: "IPv6", scopeid: 0 },
      ],
    });
    try {
      for (const address of ["85.76.1.1", "64:ff9b::85.76.1.1", "2001:14ba:1:2::1"]) expect(isPublicAddress(address), address).toBe(false);
      for (const address of ["85.76.2.1", "64:ff9b::85.76.2.1", "2001:14ba:1:3::1"]) expect(isPublicAddress(address), address).toBe(true);
    } finally {
      vi.mocked(os.networkInterfaces).mockReturnValue({});
    }
  });
});

describe("opening a link", () => {
  const open: { close(): unknown }[] = [];
  afterEach(() => void open.splice(0).forEach((server) => server.close()));
  async function listen(server: Server | ReturnType<typeof createTcpServer>): Promise<number> {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    open.push({ close: () => ("closeAllConnections" in server && server.closeAllConnections(), server.close()) });
    return (server.address() as AddressInfo).port;
  }
  const site = (answer: RequestListener) => listen(createServer(answer));

  /** DNS for the test, one answer after another for a name; and the test's own servers stand for public ones. */
  function network(names: Record<string, string[][]>, timeoutMs = 2_000) {
    const asked: string[] = [];
    return {
      asked,
      timeoutMs,
      isPublic: (address: string) => address === "127.0.0.1" || isPublicAddress(address),
      lookup: (host: string, _options: unknown, done: (err: Error | null, found: { address: string; family: number }[]) => void) => {
        asked.push(host);
        const found = names[host]?.shift();
        if (!found) return done(new Error(`${host} isn't in the test's DNS`), []);
        done(null, found.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })));
      },
    };
  }

  it("gets the file, and tells the site nothing about the user", async () => {
    let seen: unknown;
    const port = await site((req, res) => {
      seen = req.headers;
      res.writeHead(200, { "Content-Type": "application/pdf" }).end("PDF ä");
    });
    const res = await fetchPublic(new URL(`http://files.example:${port}/a.pdf`), network({ "files.example": [["127.0.0.1"]] }));
    expect([res.status, res.headers.get("content-type"), await res.text()]).toEqual([200, "application/pdf", "PDF ä"]);
    expect(seen).toEqual({ host: `files.example:${port}`, accept: "*/*", "accept-encoding": "identity", connection: "close" });
  });

  it.each([
    "http://127.0.0.1:PORT/", "http://2130706433:PORT/", "http://0x7f.1:PORT/", "http://127.1:PORT/", "http://localhost:PORT/", "http://localhost.:PORT/", "http://0:PORT/",
    "http://[::1]:PORT/", "http://[::ffff:127.0.0.1]:PORT/", "http://[::ffff:7f00:1]:PORT/", "https://127.0.0.1:PORT/", "http://192.168.1.1/", "http://169.254.169.254/latest/meta-data/",
  ])("refuses %s before connecting", async (link) => {
    let reached = 0;
    const port = await listen(createTcpServer(() => void reached++));
    await expect(fetchPublic(new URL(link.replace("PORT", String(port))))).rejects.toThrow(/isn't a public website/);
    expect(reached).toBe(0);
  });

  it.each(["file:///etc/passwd", "ftp://files.example/a", "data:text/plain,x", "blob:x"])("refuses %s", async (link) => {
    await expect(fetchPublic(new URL(link))).rejects.toThrow(/isn't a public website/);
  });

  it("refuses a name that has a private address, even among public ones", async () => {
    for (const found of [["192.168.1.1"], ["fd00::1"], ["::ffff:10.0.0.1"], ["93.184.215.14", "10.0.0.1"], []]) {
      await expect(fetchPublic(new URL("http://home.example/"), network({ "home.example": [found] })), found.join()).rejects.toThrow(/isn't a public website/);
    }
  });

  it("checks every redirect again, with a new lookup, and connects to the address it checked", async () => {
    const port = await site((req, res) => {
      const to = decodeURIComponent(req.url!.slice(1));
      if (to) res.writeHead(302, { Location: to }).end();
      else res.end("reached");
    });
    const start = (to: string) => new URL(`http://a.example:${port}/${encodeURIComponent(to)}`);
    const from = (names: Record<string, string[][]> = {}) => network({ "a.example": [["127.0.0.1"], ["192.168.1.1"]], ...names });
    // The name's second answer is private: as when its owner points it at the home router after the first check
    await expect(fetchPublic(start(`http://a.example:${port}/`), from())).rejects.toThrow(/a\.example.* isn't a public website/);
    await expect(fetchPublic(start("http://b.example/"), from({ "b.example": [["10.0.0.1"]] }))).rejects.toThrow(/b\.example isn't a public website/);
    for (const to of ["http://192.168.1.1/", "http://[::1]/", "file:///etc/passwd"]) await expect(fetchPublic(start(to), from()), to).rejects.toThrow(/isn't a public website/);
    const dns = from({ "b.example": [["127.0.0.1"], ["192.168.1.1"]] });
    expect(await (await fetchPublic(start(`http://b.example:${port}/`), dns)).text()).toBe("reached");
    expect(dns.asked).toEqual(["a.example", "b.example"]);
  });

  it("follows relative and UTF-8 redirects, but not forever", async () => {
    const port = await site((req, res) => {
      if (req.url === "/start") res.writeHead(301, { Location: Buffer.from("/Kevät ä.pdf").toString("latin1") }).end();
      else if (req.url === "/loop") res.writeHead(302, { Location: "/loop" }).end();
      else res.end(req.url);
    });
    const dns = () => network({ "a.example": Array.from({ length: 30 }, () => ["127.0.0.1"]) });
    expect(await (await fetchPublic(new URL(`http://a.example:${port}/start`), dns())).text()).toBe("/Kev%C3%A4t%20%C3%A4.pdf");
    const loop = dns();
    await expect(fetchPublic(new URL(`http://a.example:${port}/loop`), loop)).rejects.toThrow(/redirected too many times/);
    // As fetch() does: the page and 20 redirects
    expect(loop.asked).toHaveLength(21);
  });

  it("gives up on a site that says nothing, or stops in the middle", async () => {
    const silent = await listen(createTcpServer(() => undefined));
    await expect(fetchPublic(new URL(`http://a.example:${silent}/`), network({ "a.example": [["127.0.0.1"]] }, 100))).rejects.toThrow(/didn't answer in time/);
    const stops = await site((_req, res) => void res.writeHead(200).write("half"));
    const res = await fetchPublic(new URL(`http://a.example:${stops}/`), network({ "a.example": [["127.0.0.1"]] }, 100));
    await expect(res.text()).rejects.toThrow();
  });

  it.each(["HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n", ""])("gives up on a site that ends without an answer: %j", async (says) => {
    const port = await listen(createTcpServer((socket) => void socket.on("error", () => undefined).once("data", () => (says ? socket.write(says) : socket.end()))));
    // Long before the time limit
    await expect(fetchPublic(new URL(`http://a.example:${port}/`), network({ "a.example": [["127.0.0.1"]] }, 60_000))).rejects.toThrow();
  });

  it("unpacks a file that the site sends packed all the same, like fetch() on Cloudflare", async () => {
    const file = Buffer.from("PDF ä ".repeat(5_000));
    const packed: Record<string, Buffer> = { gzip: gzipSync(file), br: brotliCompressSync(file), half: gzipSync(file).subarray(0, 60), huge: gzipSync(Buffer.alloc(51 * 1024 * 1024)) };
    let closed = 0;
    const port = await site((req, res) => {
      const name = req.url!.slice(1);
      res.once("close", () => closed++);
      res.writeHead(200, { "Content-Encoding": name === "br" ? "br" : "gzip", "Content-Type": "application/pdf" }).write(packed[name]);
      // The last one goes on for as long as someone reads
      if (name !== "huge") res.end();
    });
    const get = (name: string) => fetchPublic(new URL(`http://a.example:${port}/${name}`), network({ "a.example": [["127.0.0.1"]] }));
    for (const name of ["gzip", "br"]) expect((await readResponseCapped(await get(name))).equals(file), name).toBe(true);
    await expect(readResponseCapped(await get("half"))).rejects.toThrow();
    // The limit counts what it unpacks to
    await expect(readResponseCapped(await get("huge"))).rejects.toThrow(/50 MB/);
    await vi.waitFor(() => expect(closed).toBe(4));
  });

  it("stops an endless file at the tools' size limit", async () => {
    let closed = false;
    const port = await site((_req, res) => {
      res.once("close", () => (closed = true));
      const more = () => void (res.writable && res.write(Buffer.alloc(1024 * 1024), () => setImmediate(more)));
      more();
    });
    const res = await fetchPublic(new URL(`http://a.example:${port}/`), network({ "a.example": [["127.0.0.1"]] }));
    await expect(readResponseCapped(res)).rejects.toThrow(/50 MB/);
    await vi.waitFor(() => expect(closed).toBe(true));
  });

  it("passes on what a site answers without a file", async () => {
    const port = await site((req, res) => res.writeHead(Number(req.url!.slice(1))).end());
    for (const status of [204, 304, 404, 500]) {
      const res = await fetchPublic(new URL(`http://a.example:${port}/${status}`), network({ "a.example": [["127.0.0.1"]] }));
      expect(res.status).toBe(status);
    }
  });
});
