import { afterEach, describe, expect, it, vi } from "vitest";
import { OutsideFinlandError, outsideFinland, rayColo, workersTransport } from "../src/transport.js";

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
