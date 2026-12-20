/** What the browser saw (CSP violations, console errors, documents) and the sign-in's binding cookie. */
import type { BrowserContext, Page } from "@playwright/test";

export interface CspReport {
  directive: string;
  blocked: string;
  page: string;
}

/**
 * A page as the browser had it when it was parsed: a page that moves on by
 * itself (meta refresh) can't be read by the test after it has started to.
 */
export interface SeenDocument {
  url: string;
  heading: string | null;
  refresh: string | null;
}

/**
 * Collects `securitypolicyviolation` events from every page of the context
 * (an init script, which CSP doesn't block) and console errors and uncaught
 * errors. Chrome reports a blocked form post or redirect both ways. Also
 * notes every document the context loads.
 */
export async function watchBrowser(context: BrowserContext) {
  const violations: CspReport[] = [];
  const consoleErrors: string[] = [];
  const documents: SeenDocument[] = [];
  await context.exposeFunction("__e2eCspViolation", (report: CspReport) => {
    violations.push(report);
  });
  await context.exposeFunction("__e2eDocument", (seen: SeenDocument) => {
    documents.push(seen);
  });
  await context.addInitScript(`document.addEventListener("securitypolicyviolation", function (e) {
  window.__e2eCspViolation({ directive: e.effectiveDirective || e.violatedDirective, blocked: e.blockedURI, page: e.documentURI });
});
document.addEventListener("DOMContentLoaded", function () {
  var h1 = document.querySelector("h1"), refresh = document.querySelector('meta[http-equiv="refresh"]');
  window.__e2eDocument({ url: location.href, heading: h1 ? h1.textContent : null, refresh: refresh ? refresh.getAttribute("content") : null });
});`);
  /** HTTP error statuses a test expects pages to answer with: Chrome logs each as a console error */
  const expectedStatuses = new Set<number>();
  context.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const status = /^Failed to load resource: the server responded with a status of (\d+)/.exec(msg.text())?.[1];
    if (status && expectedStatuses.has(Number(status))) return;
    consoleErrors.push(msg.text());
  });
  context.on("weberror", (err) => consoleErrors.push(String(err.error())));
  return {
    violations,
    consoleErrors,
    documents,
    expectStatus(status: number) {
      expectedStatuses.add(status);
    },
  };
}

/**
 * Runs one sign-in step (a click that posts the form) and returns the Worker's
 * answer to the post, with its __Host-wm-… Set-Cookie headers.
 */
export async function signInStep(page: Page, action: () => Promise<void>) {
  const answer = page.waitForResponse(
    (r) => r.request().method() === "POST" && ["/authorize", "/signin"].includes(new URL(r.url()).pathname),
  );
  await action();
  const response = await answer;
  const setCookies = (await response.headersArray())
    .filter((h) => h.name.toLowerCase() === "set-cookie")
    .flatMap((h) => h.value.split("\n"))
    .filter((c) => c.startsWith("__Host-wm-"));
  return { status: response.status(), setCookies };
}

const BINDING = /^__Host-wm-/;

/** A Set-Cookie that renews the binding cookie: every attribute, and the full 15 minutes */
export const RENEWED = /^__Host-wm-[\w-]+=[\w-]+; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=900$/;

/** The sign-in's binding cookie in the browser, as the browser keeps it. */
export async function bindingCookies(context: BrowserContext, worker: URL) {
  return (await context.cookies(worker.href)).filter((c) => BINDING.test(c.name));
}

/**
 * Moves the binding cookie's expiry to `secondsLeft` from now, as if the
 * person had spent most of the sign-in's 15 minutes on this step already.
 */
export async function ageBindingCookies(context: BrowserContext, worker: URL, secondsLeft: number): Promise<void> {
  const cookies = await bindingCookies(context, worker);
  await context.addCookies(
    cookies.map((c) => ({
      name: c.name,
      value: c.value,
      // __Host- cookies have no Domain attribute; Chrome takes a bare host here as host-only
      domain: worker.hostname,
      path: "/",
      expires: Math.floor(Date.now() / 1000) + secondsLeft,
      httpOnly: true,
      secure: true,
      sameSite: "Strict" as const,
    })),
  );
  const aged = await bindingCookies(context, worker);
  if (aged.length !== cookies.length || aged.some((c) => c.expires > Date.now() / 1000 + secondsLeft + 1)) {
    throw new Error("The binding cookie wasn't aged");
  }
}
