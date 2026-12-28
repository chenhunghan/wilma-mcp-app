import { DOWNLOAD_TIMEOUT_MS, WilmaClient } from "@wilm-ai/wilma-client/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env.js";
import { OutsideFinlandError, outsideFinland, rayColo, workersTransport } from "../src/transport.js";
import { MaybeSentError, sendOnce } from "../src/writes.js";
import { fetchExternalFile } from "../src/wilma.js";

afterEach(() => vi.unstubAllGlobals());

function stubFetch(headers: Record<string, string>, status = 200) {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response("{}", { status, headers }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const request = { url: "https://example.inschool.fi/token", method: "GET", headers: {} };

describe("rayColo", () => {
  it("reads the data center at the end of cf-ray", () => {
    expect(rayColo("8f1c2a3b4c5d6e7f-HEL")).toBe("HEL");
    expect(rayColo(null)).toBeNull();
    expect(rayColo("garbage")).toBeNull();
  });
});

describe("workersTransport", () => {
  it("passes replies through Helsinki, with every Set-Cookie", async () => {
    const headers = new Headers({ "cf-ray": "abc-HEL" });
    headers.append("set-cookie", "Wilma2SID=1; Path=/");
    headers.append("set-cookie", "other=2; Path=/");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200, headers })));
    const reply = await workersTransport(new Set(["HEL"]))(request);
    expect(reply.status).toBe(200);
    expect(reply.setCookies).toEqual(["Wilma2SID=1; Path=/", "other=2; Path=/"]);
  });

  it("never follows redirects itself", async () => {
    const fetchMock = stubFetch({ "cf-ray": "abc-HEL", location: "/login" }, 302);
    const reply = await workersTransport(new Set(["HEL"]))(request);
    expect(reply.status).toBe(302);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: "manual" });
  });

  it("refuses a reply through a data center outside Finland, whatever its status", async () => {
    stubFetch({ "cf-ray": "abc-FRA" }, 403);
    await expect(workersTransport(new Set(["HEL"]))(request)).rejects.toBeInstanceOf(OutsideFinlandError);
  });

  it("accepts Wilmas without cf-ray, and anything when the check is off", async () => {
    stubFetch({});
    await expect(workersTransport(new Set(["HEL"]))(request)).resolves.toMatchObject({ status: 200 });
    stubFetch({ "cf-ray": "abc-IAD" });
    await expect(workersTransport(new Set())(request)).resolves.toMatchObject({ status: 200 });
  });

  it("finds the error inside the client's wrapping", () => {
    const inner = new OutsideFinlandError("ARN");
    const wrapped = new Error("fetch failed", { cause: new Error("network", { cause: inner }) });
    expect(outsideFinland(wrapped)).toBe(inner);
    expect(outsideFinland(new Error("other"))).toBeNull();
  });
});

describe("a form that Wilma answers with a redirect", () => {
  it.each([307, 308, 303])("is sent once: HTTP %i", async (status) => {
    const posts: string[] = [];
    vi.stubGlobal("fetch", async (url: string, { method }: RequestInit) => {
      const { pathname } = new URL(url);
      if (pathname === "/login" && method === "GET") return new Response('<input type="hidden" name="SESSIONID" value="s">');
      if (pathname === "/login") return new Response(null, { status: 303, headers: { Location: "/", "Set-Cookie": "Wilma2SID=s; Path=/" } });
      if (method !== "POST") return new Response("<html></html>");
      posts.push(pathname);
      return new Response(null, { status, headers: { Location: "/!102/forms/41/new" } });
    });
    const client = await WilmaClient.login({ baseUrl: "https://school.example", username: "u", password: "p" }, undefined, { transport: workersTransport(new Set()) });
    const sent = sendOnce(() => client.forStudent("101")["session"].submit("/forms/41/new", { a: "b" }));
    if (status === 303) await sent;
    else await expect(sent).rejects.toBeInstanceOf(MaybeSentError);
    expect(posts).toEqual(["/!101/forms/41/new"]);
  });
});

it("still tells that a form wasn't sent when a 307 leads to the login page", async () => {
  vi.stubGlobal("fetch", async () => new Response(null, { status: 307, headers: { Location: "/login" } }));
  await expect(workersTransport(new Set())({ ...request, method: "POST", url: "https://school.example/!101/forms/41/new" })).resolves.toMatchObject({ status: 307 });
});

describe("a file on another site", () => {
  const FILE = "https://files.example/a.pdf";
  const PDF = { headers: { "Content-Type": "application/pdf" } };
  afterEach(() => vi.useRealTimers());

  it("is given up when the site doesn't answer", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", (_: URL, { signal }: RequestInit) => new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason))));
    const file = expect(fetchExternalFile({} as Env, FILE)).rejects.toThrow("files.example didn't answer in time");
    await vi.advanceTimersByTimeAsync(DOWNLOAD_TIMEOUT_MS);
    await file;
  });

  it("may take long, but not stop halfway", async () => {
    vi.useFakeTimers();
    let site!: ReadableStreamDefaultController<Uint8Array>;
    vi.stubGlobal("fetch", async (_: URL, { signal }: RequestInit) => {
      const body = new ReadableStream<Uint8Array>({ start: (c) => void (site = c) });
      signal?.addEventListener("abort", () => site.error(signal.reason));
      return new Response(body, PDF);
    });
    const reader = (await fetchExternalFile({} as Env, FILE))!.body!.getReader();
    for (let part = 0; part < 3; part++) {
      await vi.advanceTimersByTimeAsync(DOWNLOAD_TIMEOUT_MS - 1_000);
      site.enqueue(new Uint8Array([part]));
      expect((await reader.read()).value).toEqual(new Uint8Array([part]));
    }
    const stalled = expect(reader.read()).rejects.toThrow("files.example didn't answer in time");
    await vi.advanceTimersByTimeAsync(DOWNLOAD_TIMEOUT_MS);
    await stalled;
  });
});
