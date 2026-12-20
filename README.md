# wilma-mcp-app

Your own [WilmAI](https://github.com/aikarjal/wilmai) on Cloudflare Workers: Wilma, Finland's school system, as a remote MCP server for **ChatGPT, Muse and Claude** on the web, desktop and phone. One Worker serves every assistant you connect, and they share one Wilma login and one Wilma session.

> Independent open-source project, not affiliated with Visma or the official Wilma service. Built on [`@wilm-ai/wilma-client`](https://www.npmjs.com/package/@wilm-ai/wilma-client) and WilmAI's MCP tools (MIT).

**Status: spike.** It works end to end in development; real-account checks are listed under [Verification](#verification).

## How it works

- **MCP over Streamable HTTP** at `https://<your-worker>/mcp`, behind OAuth 2.1 (dynamic client registration, client metadata documents, PKCE) from `@cloudflare/workers-oauth-provider`. Each assistant connects with its own grant.
- **Sign-in on the Worker's own page:** this server's PIN (`OWNER_PIN`), then your school's Wilma, username and password. If the account uses two-step verification, the page asks for a code, and offers to save the authenticator setup key so it never has to ask again. Assistants never see the password or codes.
- **The same tools and JSON as `wilma mcp`:** WilmAI's tool layer is copied into `src/vendor/wilmai` with five changed import lines and two widened types (see its README), running on `@wilm-ai/wilma-client/core`. Tools: summary, schedule, homework, exams, grades, gradebook, lesson notes and their summary, contacts, messages, news and attachments, printouts, plus this server's `wilma_account`, `wilma_find_school`, `wilma_login` (a one-time sign-in link) and `wilma_logout`.
- **One Wilma session for every assistant.** Wilma allows one session per account. The session (cookies) is kept sealed in a Durable Object, and every request continues it; Wilma's own redirect to its login page triggers one new login.

### Runs in Finland

Some cities' Wilmas (Helsinki, Vantaa, Turku…) are behind a Cloudflare rule that refuses requests reaching Cloudflare outside Finland. MCP requests come from the assistants' servers, mostly in the US, so a Worker would normally run there. Measured from Workers placed in three regions (`GET /token`, the step before any password is sent):

| Worker placement | Ran in | Helsinki | Vantaa | Espoo | Turku |
|---|---|---|---|---|---|
| `aws:us-east-1` | Ashburn | 403 | 403 | 200 | 403 |
| `aws:eu-central-1` | Frankfurt | 403 | 403 | 200 | 200 |
| `gcp:europe-north1` | Helsinki | 200 | 200 | 200 | 200 |

So `wrangler.jsonc` sets `"placement": { "mode": "targeted", "region": "gcp:europe-north1" }`. Cloudflare may still move a Worker during maintenance, and the client reads some 403s as "this Wilma doesn't show that". So every Wilma reply's `cf-ray` (which names the data center) is checked, and a reply through anything other than `WILMA_ALLOWED_COLOS` (default `HEL`) fails with "try again in a few minutes" instead of an empty answer. Wilma requests are only made from the Worker's `fetch` handler, never from the Durable Object or a cron job, because placement doesn't apply to those.

## Deploy

Needs a Cloudflare account (the free plan works for the spike) and Node 20+.

```sh
npm install
npx wrangler secret put OWNER_PIN   # a PIN only you know, at least 4 characters
npm run deploy                             # or: cf deploy
```

Open `https://wilma-mcp-app.<you>.workers.dev` for the setup steps. Optional: `TOKEN_ENCRYPTION_KEY` (`openssl rand -hex 32`) before the first sign-in; without it the Worker generates its key once.

### Add it to your assistants

- **ChatGPT:** Settings → developer mode, then add an app with `https://<your-worker>/mcp` and OAuth.
- **Muse:** paste this, with your address (the Worker serves the setup guide at `/muse.md`, with your host filled in, so it works while this repo is private):

  ```text
  Install wilma-mcp-app. My Worker is https://wilma-mcp-app.<you>.workers.dev
  Follow https://wilma-mcp-app.<you>.workers.dev/muse.md for the setup.
  ```

- **Claude:** Customize → Connectors → Add custom connector, paste the address.

## Develop

```sh
cp .dev.vars.example .dev.vars    # WILMA_ALLOWED_COLOS empty: your machine isn't Cloudflare's HEL
npm run dev
npm test                          # unit tests (vault, two-step codes, transport, schools, tool list)
npm run check                     # TypeScript
npx playwright install chromium   # once
npm run test:e2e                  # browser tests of the sign-in pages (below)
```

`npm run test:e2e` runs the Worker as it deploys (wrangler's bundle in Miniflare, in memory) with a fake Wilma behind its outbound fetch and a fake chat app, and drives Chromium through the sign-in pages: connecting an app (with and without two-step verification, and already logged in), a one-time sign-in link, and the sign-in cookie. Every page must load without a CSP violation or console error. Where Playwright's Chromium can't be installed, `E2E_CHROMIUM_PATH` points it at another Chromium build.

## Privacy

- The Wilma password, the authenticator key and the session are sealed with AES-GCM in a Durable Object in **your** Cloudflare account. The password goes only to your school's Wilma: the sign-in page accepts only `*.inschool.fi` addresses, where every listed Wilma is.
- With a saved authenticator key, the server holds both of your Wilma factors. Whoever controls your Cloudflare account or this Worker's code could log in as you. The generated encryption key sits in the same account, so it only protects against a leak of the stored data alone. Saving the key is optional: without it, you get a sign-in link whenever Wilma asks for a code.
- Sign-in limits: 5 wrong PINs per network lock that network out for 15 minutes. 50 wrong PINs a day from everyone together refuse every PIN until the day is over; connected apps keep working. Wilma logins from the sign-in pages: 5 per sign-in or link, 10 per 15 minutes in all. After Wilma refuses the saved password, tools stop using it until you sign in again.
- Cloudflare stores no logs of this Worker (`observability` off); nothing logs requests, tool arguments or results.
- What the assistants read goes to their providers, as when you paste it into a chat.
- Wilma allows one session per account: when this server logs in, Wilma logs you out in your browser. Ask an assistant to log out of Wilma (`wilma_logout`) to use it in the browser.

## Upstream

The aim is to give back to WilmAI rather than fork it. Candidates, each small and runtime-neutral:

1. Export the school list (or a search) from `@wilm-ai/wilma-client/core`; today it's read with `node:fs` and not exported.
2. A Workers transport example, with an optional "only these data centers" check.
3. A runtime-neutral MCP tool layer (definitions as data, registered by each host with its own SDK version), so this repo can drop `src/vendor/wilmai`.
4. An optional lock next to `sharedSession`, so two processes don't log in at once.
5. Tool output size: measure, then trim (see below).

### Output size

Every conversation with this server starts with about **4,900 tokens** of fixed context: about 680 for the server instructions and about 4,200 for the 20 tool definitions (`wilma_schedule` 1,483 characters, `wilma_grades` 1,244, `wilma_summary` 1,233). Tool answers are compact JSON without bookkeeping fields, with default limits. Their real sizes still need measuring with a real family's data. Trims to shared JSON belong upstream, so the CLI and this server keep the same answers.

## Verification

- [x] Unit tests: vault sealing and lockout, RFC 6238 codes, the data-center check, school search, the tool list.
- [x] Security review of the sign-in pages (December 2026). Fixed: parallel password guesses through a sign-in link, distributed PIN guessing, quota exhaustion, app matching by host alone, non-Wilma addresses, silent loss of the login on a key change. Open: no page to list or revoke connected apps.
- [x] Local workerd: setup page, OAuth discovery, registration, 401 without a token, PIN, school choice, browser binding.
- [x] Browser tests (Chromium, fake Wilma): connect, two-step code, already logged in, one-time link, the cookie renewed on every step, the expired page. Each fails against the two sign-in bugs of December 2026 (cookie set on the first page only; a redirect after the last form post).
- [ ] A real Wilma login from the deployed Worker (with and without two-step verification).
- [ ] `wilma_summary` and the other tools with real data; answer sizes per tool.
- [ ] ChatGPT and Muse connected to the same Worker, sharing the session. Muse's return address is on the known list (`agent.meta.ai/api/hatch/oauth/callback`).
- [ ] Free-plan limits: subrequests (50 per call) and CPU time on a family with several children.

## License

MIT. `src/vendor/wilmai` is MIT, copyright Antti Karjalainen (see its `LICENSE`).
