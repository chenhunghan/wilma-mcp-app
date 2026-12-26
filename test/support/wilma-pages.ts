/** The real client library on made-up pages: a transport that answers from memory, with no network. */
import { WilmaClient } from "@wilm-ai/wilma-client/core";
import type { WilmaAccess } from "../../src/vendor/wilmai/agent-data.js";

export type Answer = string | { status?: number; location?: string; body?: string } | Error;

const sessionOn = (domain: string) => JSON.stringify({
  version: "tough-cookie@4.1.4",
  storeType: "MemoryCookieStore",
  rejectPublicSuffixes: true,
  cookies: [{ key: "Wilma2SID", value: "sid", domain, path: "/", hostOnly: true }],
});

/** Children 101 (Aino) and 102 (Eetu); `answer` gives each request's page, and `requests` keeps what was asked. */
export function wilmaPages(answer: (route: string, body: string | undefined) => Answer | undefined, host = "school.example") {
  const requests: string[] = [];
  const root = WilmaClient.resumeSession(`https://${host}`, sessionOn(host), {
    transport: async ({ url, method, body }) => {
      const { pathname, search } = new URL(url);
      const route = `${method} ${pathname}${search}`;
      requests.push(route);
      const given = pathname.endsWith("/me/roles") ? "{}" : (answer(route, body as string | undefined) ?? { status: 404 });
      if (given instanceof Error) throw given;
      const { status = 200, location, body: page = "" } = typeof given === "string" ? { body: given } : given;
      return { status, headers: new Headers({ "Content-Type": "text/html", ...(location && { Location: location }) }), setCookies: [], body: page };
    },
  })!;
  const children = [
    { studentNumber: "101", name: "Virtanen Aino", account: 0 },
    { studentNumber: "102", name: "Virtanen Eetu", account: 0 },
  ];
  const access = {
    students: async () => children,
    selectStudents: async (name: string) => children.filter((c) => c.studentNumber === name || c.name.includes(name)),
    client: async (c: { studentNumber: string }) => root.forStudent(c.studentNumber),
  } as unknown as WilmaAccess;
  return { access, requests };
}
