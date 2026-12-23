# wilma-mcp-app for developers

The [README](../README.md) is for parents who deploy with the button. This page is for people who work on the code.

**Status: spike.** It works end to end in development; real-account checks are listed under [Verification](#verification).

## How it works

- **MCP over Streamable HTTP** at `https://<your-worker>/mcp`, behind OAuth 2.1 (dynamic client registration, client metadata documents, PKCE) from `@cloudflare/workers-oauth-provider`. Each assistant connects with its own grant.
- **Sign-in on the Worker's own page:** this server's PIN (`OWNER_PIN`), then your school's Wilma, username and password. If the account uses two-step verification, the page asks for a code, and offers to save the authenticator setup key so it never has to ask again. Assistants never see the password or codes.
- **The same tools and JSON as `wilma mcp`:** WilmAI's tool layer is copied into `src/vendor/wilmai` with five changed import lines and two widened types (see its README), running on `@wilm-ai/wilma-client/core`. Tools: summary, schedule, homework, exams, grades, gradebook, lesson notes and their summary, contacts, messages, news and attachments, printouts, plus this server's `wilma_calendar` (Wilma's own dates: exams, days without lessons or off their usual hours, invitation times and sign-up deadlines, modelled on WilmAI Home's family calendar; it opens only invitations already read, at most three per child, so nothing is marked read), `wilma_account`, `wilma_find_school`, `wilma_login` (a one-time sign-in link), `wilma_logout` and the write tools below.
- **One Wilma session for every assistant.** Wilma allows one session per account. The session (cookies) is kept sealed in a Durable Object, and every request continues it; Wilma's own redirect to its login page triggers one new login.

## Writes

Tools that change Wilma use `@wilm-ai/wilma-client/write`, the same code as WilmAI Home. Each is a pair: a form tool that reads Wilma's own form and changes nothing, then a send tool. The send tool reads the form again and posts it only if the call names what the user agreed to: the time slot's start, the day the absence report is for and one of the school's reasons, the kind of answer (private or open discussion), or a new message's recipients as Wilma's form names them. A new message's recipients come only from Wilma's own lists for that child, named by their compose link's `r_…` parameters, so a call can't point the form at another page. Otherwise it answers "Nothing was sent to Wilma." `src/writes.ts` holds what they share:

- `WRITE_ANNOTATIONS` (destructive, not idempotent, open world), so apps ask before each call.
- An hourly limit per kind in the vault: 20 invitation answers, 10 absence reports, 20 messages and answers together. One kind looping can't use up another's.
- `writeError`: says whether anything reached Wilma. "Unconfirmed" means the form reached Wilma but the result didn't show, so the tool tells the assistant not to send again and where the user can check.

What has been sent to a real Wilma (WilmAI Home's notes, October 2026, Helsinki): a new message, an answer in an open discussion, and an invitation sign-up. Not yet sent for real by anyone: a private answer, "won't attend" and an absence report. For those, Wilma's answer after sending is unseen, so wilma-client may call one that went through unconfirmed. The tools then point the user to where it would show (the thread, sent messages, the child's lesson notes) instead of sending again.

## Runs in Finland

Some cities' Wilmas (Helsinki, Vantaa, Turku…) are behind a Cloudflare rule that refuses requests reaching Cloudflare outside Finland. MCP requests come from the assistants' servers, mostly in the US, so a Worker would normally run there. Measured from Workers placed in three regions (`GET /token`, the step before any password is sent):

| Worker placement | Ran in | Helsinki | Vantaa | Espoo | Turku |
|---|---|---|---|---|---|
| `aws:us-east-1` | Ashburn | 403 | 403 | 200 | 403 |
| `aws:eu-central-1` | Frankfurt | 403 | 403 | 200 | 200 |
| `gcp:europe-north1` | Helsinki | 200 | 200 | 200 | 200 |

So `wrangler.jsonc` sets `"placement": { "mode": "targeted", "region": "gcp:europe-north1" }`. Cloudflare may still move a Worker during maintenance, and the client reads some 403s as "this Wilma doesn't show that". So every Wilma reply's `cf-ray` (which names the data center) is checked, and a reply through anything other than `WILMA_ALLOWED_COLOS` (default `HEL`) fails with "try again in a few minutes" instead of an empty answer. Wilma requests are only made from the Worker's `fetch` handler, never from the Durable Object or a cron job, because placement doesn't apply to those.

## Deploy from the command line

Needs a Cloudflare account and Node 20+.

```sh
npm install
npx wrangler secret put OWNER_PIN   # a PIN only you know, at least 4 characters
npm run deploy
```

Optional: `TOKEN_ENCRYPTION_KEY` (`openssl rand -hex 32`) before the first sign-in; without it the Worker generates its key once.

`npm run deploy` runs `scripts/update-bootstrap.mjs` before `wrangler deploy`. In a copy without `.github/workflows/update-wilma-mcp-app.yml` it prints the one-time auto-update link; elsewhere it prints nothing. It always exits 0 and never prints the git remote.

The same script with `--var` gives `wrangler deploy` the `UPDATES_OFF` variable: `owner/repo#branch` while the copy lacks the workflow, `unknown` when the build can't tell its repository, empty otherwise (and upstream). While it's set, the server's instructions ask the assistant to tell the user, once, to open `/updates/<token>` and click **Commit changes**; that link opens GitHub's editor with the workflow filled in (`src/updates.ts`). The token is an HMAC under the server's key, so the copy's repository name isn't shown to anyone who only guesses the path. Committing the workflow rebuilds the copy and the line disappears.

## Develop

```sh
cp .dev.vars.example .dev.vars    # then set OWNER_PIN
npm run dev                       # turns the data-center check off: your machine isn't Cloudflare's HEL
npm test                          # unit tests (vault, two-step codes, transport, schools, tool list, deploy config, updater)
npm run check                     # TypeScript
npx playwright install chromium   # once
npm run test:e2e                  # browser tests of the sign-in pages (below)
```

`npm run test:e2e` runs the Worker as it deploys (wrangler's bundle in Miniflare, in memory) with a fake Wilma behind its outbound fetch and a fake chat app, and drives Chromium through the sign-in pages: connecting an app (with and without two-step verification, and already logged in), a one-time sign-in link, and the sign-in cookie. Every page must load without a CSP violation or console error. Where Playwright's Chromium can't be installed, `E2E_CHROMIUM_PATH` points it at another Chromium build.

`.dev.vars.example` lists only `OWNER_PIN`, because the Deploy to Cloudflare form asks for every variable in it. `npm run dev` sets `WILMA_ALLOWED_COLOS` to empty with `--var` instead.

## Releases and auto-updates

- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/). release-please (`.github/workflows/release-please.yml`, node release type) opens a release pull request from them; merging it bumps `package.json`, writes `CHANGELOG.md` and tags `wilma-mcp-app-vX.Y.Z`.
- People's copies run `.github/workflows/update-wilma-mcp-app.yml` once a day, only when the repository isn't `chenhunghan/wilma-mcp-app`. It compares the copy's `package.json` version with `main`'s, downloads the release tag, merges `wrangler.jsonc` with the new release's `scripts/merge-wrangler.mjs`, replaces every other file except `.github/`, and pushes. Workers Builds then redeploys the copy. The workflow in a copy never updates, so anything that may need fixing later belongs in a script that ships with the release.
- The Deploy button's copy has no `.github/`, so `docs/update-wilma-mcp-app.yml` holds the same workflow. `test/update-bootstrap.test.ts` keeps the two files identical. Change both together.
- `scripts/merge-wrangler.mjs` tries a three-way merge first. If that clashes, if the release the copy had can't be downloaded, or if the merged file loses the copy's Worker name or resource IDs, it takes the new release's file and writes the copy's name and resource IDs back in, in each `env` too. A release change is never dropped; edits a parent made to `wrangler.jsonc` can be. `test/updater.test.ts` runs the workflow's own steps against fake releases.

## Upstream

The aim is to give back to WilmAI rather than fork it. Candidates, each small and runtime-neutral:

1. Export the school list (or a search) from `@wilm-ai/wilma-client/core`; today it's read with `node:fs` and not exported.
2. A Workers transport example, with an optional "only these data centers" check.
3. A runtime-neutral MCP tool layer (definitions as data, registered by each host with its own SDK version), so this repo can drop `src/vendor/wilmai`.
4. An optional lock next to `sharedSession`, so two processes don't log in at once.
5. Tool output size: measure, then trim (see below).

### Output size

Every conversation with this server starts with about **7,700 tokens** of fixed context: the server instructions (2,021 characters; about 176 more, one line, while a copy's automatic updates are off) and the 30 tool definitions (24,973 characters; the largest are `wilma_send_message`, `wilma_answer_invitation` and `wilma_report_absence`). Measured on a two-child family's real data (December 2026, sizes only), the trims in [aikarjal/wilmai#33](https://github.com/aikarjal/wilmai/pull/33) and [#34](https://github.com/aikarjal/wilmai/pull/34) took `wilma_list_news` from 9,263 to 4,032 characters, a week's `wilma_schedule` from 9,629 to 5,671 and `wilma_list_messages` from 7,106 to 4,969. Trims to shared JSON belong upstream, so the CLI and this server keep the same answers.

## Verification

- [x] Unit tests: vault sealing and lockout, RFC 6238 codes, the data-center check, school search, the tool list, invitation booking, the calendar, absence reports, answers and new messages.
- [x] Security review of the sign-in pages (December 2026). Fixed: parallel password guesses through a sign-in link, distributed PIN guessing, quota exhaustion, app matching by host alone, non-Wilma addresses, silent loss of the login on a key change.
- [x] Second security review (December 2026), after the Settings page. Fixed: a Disconnect undone by a racing token refresh (disconnected grant ids are now refused at `/mcp` and `/token`), no way out of the 24-hour PIN lockout (a new `OWNER_PIN` resets the counters), Forget leaving sign-in links and sign-ins in progress, a sign-in link usable without the PIN to guess the saved password, an open redirect on the OAuth error path, an app's self-chosen name in Settings, one key signing two kinds of value without a type, the PIN field's digits pattern, a missing Origin accepted, a 500 on non-form posts. Not changed: a server-wide cap on sign-in starts (it would let anyone block the owner's sign-ins).
- [x] TLA-ts models (December 2026) of the PIN limits, login budgets, one-time links, sign-in steps, tool logins, booking, Settings sessions and Disconnect, in `spec/` (`npm run check:models`, also in CI). They found: a link completing two sign-ins, a double click connecting an app twice, a wrong PIN bringing a finished sign-in back, a new login flagged rejected for the old password, parallel tool calls each trying a refused password, and a daily PIN limit that allowed bursts. Each is fixed, replayed against the real code in `test/races.test.ts`, and kept as a `BROKEN_` switch that the checker turns on to prove the model still catches it. A second run checked the models against the code and the fixes themselves. It found a new OWNER_PIN leaving open Settings pages working until the next PIN check, Forget losing to a sign-in or tool call in flight, a `/token` check that missed a Content-Type in capitals, and "Disconnected" shown while a racing refresh wrote the grant back. Those are fixed the same way, with four more models (12 in all).
- [x] Sign-in races read again (December 2026). Fixed: a click over the login limit ending a sign-in whose accepted login was still running, a late answer from Wilma undoing the two-step code step, "Which Wilma?" sent again logging in to the Wilma picked before, and OAuth errors sent to a known callback's address with a query of its own. Tests in `test/races.test.ts` and `e2e/redirect.e2e.ts`; each race has a `BROKEN_` switch.
- [x] Local workerd: setup page, OAuth discovery, registration, 401 without a token, PIN, school choice, browser binding.
- [x] Browser tests (Chromium, fake Wilma): connect, two-step code, already logged in, one-time link, the cookie renewed on every step, the expired page. Each fails against the two sign-in bugs of December 2026 (cookie set on the first page only; a redirect after the last form post).
- [x] A real Wilma login from the deployed Worker, connected from Muse (December 2026). Not yet tried: an account with two-step verification.
- [x] The tools with a real family's data, and answer sizes per tool (see Output size).
- [ ] `wilma_calendar` on a real family's timetable, exams and invitations.
- [ ] `wilma_invitation_slots` and `wilma_answer_invitation` on a real invitation (none was open during the winter break).
- [ ] `wilma_send_reply` (a private answer) and `wilma_send_message` from this server on a real Wilma.
- [ ] `wilma_report_absence` on a real sick day. Nobody has sent Wilma's absence form for real yet (see [Writes](#writes)).
- [ ] ChatGPT and Muse connected to the same Worker, sharing the session. Muse's return address is on the known list (`agent.meta.ai/api/hatch/oauth/callback`).
- [ ] The Deploy to Cloudflare button end to end, and the one-time auto-update step in a copy (needs the repository to be public).
- [ ] Free-plan limits: subrequests (50 per call) and CPU time on a family with several children.
