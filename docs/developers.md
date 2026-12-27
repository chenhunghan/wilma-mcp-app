# wilma-mcp-app for developers

The [README](../README.md) is for parents who deploy with the button or run the command on their own computer. This page is for people who work on the code.

**Status: spike.** It works end to end in development; real-account checks are listed under [Verification](#verification).

## How it works

- **MCP over Streamable HTTP** at `https://<your-worker>/mcp`, behind OAuth 2.1 (dynamic client registration, client metadata documents, PKCE) from `@cloudflare/workers-oauth-provider`. Each assistant connects with its own grant.
- **Sign-in on the Worker's own page:** this server's PIN (`OWNER_PIN`), then your school's Wilma, username and password. One question per page. If the account uses two-step verification, it asks for a code, or for the authenticator setup key so it never has to ask again. With the key, every login has a code of its own: when the current one was used already, also by you in the browser, the tool waits for the next, 30 seconds at most. Assistants never see the password or codes.
- **The same tools and JSON as `wilma mcp`:** WilmAI's tool layer is copied into `src/vendor/wilmai` with a few small changes (listed in its README), running on `@wilm-ai/wilma-client/core`. Tools: summary, schedule, homework, exams, grades, gradebook, lesson notes and their summary, contacts, messages, news and attachments, printouts, plus this server's `wilma_calendar` (Wilma's own dates: exams, days without lessons or off their usual hours, invitation times and sign-up deadlines, modelled on WilmAI Home's family calendar; it opens only invitations already read, at most three per child, so nothing is marked read), `wilma_applications`, `wilma_leave_form` and `wilma_apply_leave` (see [Applications and decisions](#applications-and-decisions)), `wilma_account`, `wilma_find_school`, `wilma_login` (a one-time sign-in link), `wilma_logout` and the write tools below.
- **One Wilma session for every assistant.** Wilma allows one session per account. The session (cookies) is kept sealed in a Durable Object, and every request continues it; Wilma's own redirect to its login page triggers one new login.

## Writes

Tools that change Wilma use `@wilm-ai/wilma-client/write`, the same code as WilmAI Home, except `wilma_apply_leave` ([below](#applying-for-leave)). Each is a pair: a form tool that reads Wilma's own form and changes nothing, then a send tool. The send tool reads the form again and posts it only if the call names what the user agreed to: the time slot's start, the day the absence report is for and one of the school's reasons, the kind of answer (private or open discussion), or a new message's recipients as Wilma's form names them. A new message's recipients come only from Wilma's own lists for that child, named by their compose link's `r_…` parameters, so a call can't point the form at another page. Otherwise it answers "Nothing was sent to Wilma." `src/writes.ts` holds what they share:

- `WRITE_ANNOTATIONS` (destructive, not idempotent, open world), so apps ask before each call.
- An hourly limit per kind in the vault: 20 invitation answers, 10 absence reports, 10 applications for leave, 20 messages and answers together. One kind looping can't use up another's.
- `writeError`: says whether anything reached Wilma. "Unconfirmed" means the form reached Wilma but the result didn't show, so the tool tells the assistant not to send again and where the user can check.

What has been sent to a real Wilma (WilmAI Home's notes, October 2026, Helsinki): a new message, an answer in an open discussion, and an invitation sign-up. From this server: an application for leave (Helsinki, in Finnish, 26 December 2026). Not yet sent for real by anyone: a private answer, "won't attend" and an absence report. For those, Wilma's answer after sending is unseen, so wilma-client may call one that went through unconfirmed. The tools then point the user to where it would show (the thread, sent messages, the child's lesson notes) instead of sending again.

## Applications and decisions

`wilma_applications` (`src/applications.ts`) reads a child's `/decisions` page, and `wilma_leave_form` (`src/leave.ts`) the form for short leave, which `wilma_apply_leave` sends. `@wilm-ai/wilma-client` has nothing for these pages, so they use its session (`client["session"]`, private only in its types) and its form reader, which the package doesn't export.

The two that read were called on a real Wilma in Helsinki, in Finnish, on 26 December 2026: the list was the same as Wilma's page for two children. Applying worked there on the same day, asked from Muse: Wilma showed the saved form, so the tool answered "done" by the first row [below](#applying-for-leave). What's known, and from where:

| | Source |
|---|---|
| The list in English and in Finnish: one table, six columns, all rows in the page. A decision links to its own page, and may have no application; an application may have no date | Helsinki, December 2026: seen |
| A waiting application is on the same list, with no words in the three columns for the decision. Under "Decision" it has a link without words, and the form's name is a link to the same page. The leave form's name has a short code before it there, such as "A1 Lyhytaikainen poissaolo koulutyöstä" (an invented code; what it means isn't known) | Helsinki, 26 and 27 December 2026: seen |
| The heading "Päätöksen päivämäärä" | Text in a Kotka school's guide, 2024 |
| "Opiskelijalla ei ole hakemuksia tai päätöksiä." instead of an empty table | A picture in Parkano's guide, 2017 |
| The leave form's name, fields, labels, hidden values, save button and "Ohjeet" / "Instructions", in Finnish and in English | Helsinki, December 2026: seen |
| In Helsinki the forms on the page and their numbers change with the language chosen in Wilma, for one and the same child. The leave form is 314 in Finnish and 618 in English, with the same field numbers. Finnish has more forms than English | Helsinki, 26 December 2026: seen |
| Days are written as `07.01.2027` | Read in the public scripts of Wilma's date picker; Helsinki took an application with them, 26 December 2026 |
| After saving, Wilma shows the saved form, with a number of its own (`editid`) and the days, reason and guardian that were sent | Helsinki, 26 December 2026: seen by the tool |
| Not seen: Swedish pages, the empty page in English, a decision's own page, a list too long for one page, an error's markup, and what Wilma answers when it doesn't take a form | |

- The list is taken only under headings that are known. A row that isn't understood is counted, never dropped without a word, and "none" is said only for the table without rows or for Wilma's own sentence. Otherwise the answer has `page`: the page's title and column headings without numbers and the children's names, and its elements and classes. It has none of the page's other words, so it can be passed on after a look at it.
- `waiting` is said only of a row that looks as seen: nothing in any column but the school, the form and the application's date, and for the decision at most a link with an address and nothing else (no words, picture, title or class), in a list with a known column for the decision's date, on a page that is whole.
- Each city makes and numbers its own forms. Where the numbers are known (`KNOWN_WILMAS` in `src/leave.ts`, one line for each city's own host) the leave form is found by them, or by its whole name when its number is new, and its fields by their numbers. On every other host the form is found by its whole name and its fields by their labels, never by number.
- Either way it must be built as expected: exactly the two dates, the reason and the name, in that order and of those kinds, all required, each name once, the hidden keys, the save button, and a page that didn't end in the middle. A known label on another field, such as the two days swapped, also stops it. `is` in the answer says what each field is for, beside Wilma's own label.
- Two leave forms for one child are refused with an explanation: it isn't known which is right. The form also shows the child's birthday, address and teacher: the tool never gives those.

### Applying for leave

`wilma_apply_leave` reads the list and the form again, and sends only when there's one leave form (in Helsinki either name will do: when the language changed since the form was shown, it's the same application, and the answer names the form that was sent), it has the name and the guardian's name that the user agreed to, and it's built as this server knows it. It posts what a browser would: all that Wilma filled in, the two days, the reason (lines end with CRLF) and `savebtn`. What Wilma's answer means:

| Wilma's answer | The tool says |
|---|---|
| This form with a number of its own (`editid`), and our days, reason and guardian | done |
| Something else, but the list has one more undecided application on this form than just before | done, and that the user should check the days: the list doesn't show them, and it may be the other guardian's. A row counts when its name is the form's, or a code of one or two letters and digits and then the form's; not when Wilma offers another form with such a name |
| The unsaved form (`editid` 0) with an error that wasn't there before; HTTP 403 while the session lives; HTTP 429 | refused, nothing changed |
| The session had ended before Wilma took the form | nothing was sent |
| Anything else, also the empty form, a page without errors, other statuses and a lost connection | it may have gone through; don't send again |

The vault notes when an application was sent (`claimLeave`, model in `spec/leave-claim.ts`). It holds the next one for the same child back, whatever the form's number, for the rest of that day in Finland, and for as long as an earlier one's outcome is unknown. Two trips can still be applied for on one day: the refusal gives the earlier one's time, and a call that names it in `looked_after`, once the user has looked in Wilma, goes through. Each time counts once, so a call that arrives twice sends one. Nothing is sent or noted when the Wilma login was deleted or replaced while the call ran.

Siblings are often away on the same days. Each child has an application of its own, and one child's never holds back another's. An answer that isn't "done" begins with the child's name (`forChild`). Calls for two children at the same time both go through on one session. When Wilma had ended the session, and Cloudflare runs the calls in two places, only one may log in at a time: the other then answers that nothing was sent and that it can be tried again in a few seconds. So the description asks for one call after the other.

## On the owner's own computer

`npx wilma-mcp-app` runs the same vault, pages and tools without Cloudflare. `scripts/build-local.mjs` bundles `src/local/index.ts` and its libraries into one file, `dist/local/index.js`; that file and the libraries' licences are the npm package, which has no dependencies.

- **One server for every assistant** (`daemon.ts`), as one Worker is. Each assistant starts the command (`index.ts`), which only passes MCP between its stdio and that server's socket, and starts the server if none runs. The server holds an exclusive lock on `~/.wilma-mcp-app/lock`, so there's never a second one. A reset without a running server takes that lock too before it touches `data.sqlite`, and deletes the file itself only when it's broken. It ends 15 minutes after the last assistant or page (as long as a sign-in link works). A command of another version replaces a server that has no assistants. The server answers a command with the id in `server.id`, which only this user can read: on Windows another user's program could listen in its place.
- **Durable Objects** (`objects.ts`, `storage.ts`, `cloudflare.ts`): the build replaces `cloudflare:workers` with a small stand-in that runs `WilmaVault` in this process over `node:sqlite`. It has only what this project uses: one instance per name, `get`, `put`, `delete`, `list`, and calls that take turns. There are no alarms and no SQL.
- **Pages** (`web.ts`, `choose-pin.ts`): `src/site.ts` behind `node:http` on 127.0.0.1, at a port that stays the same. The first sign-in link asks the owner to choose the PIN, which takes the place of `OWNER_PIN`.
- **`env.LOCAL`** (`src/env.ts`) tells shared code that it runs here. It leaves out connected apps, changes the PIN hint and the cookies' `Secure`, and opens bulletins' links through `public-fetch.ts`, which does what `global_fetch_strictly_public` does on Cloudflare.
- **What isn't there:** OAuth, the setup page, `/muse.md`, the update link and the data-center check (`WILMA_ALLOWED_COLOS`).

`WILMA_MCP_APP_DIR` moves the data folder, `LOCAL_LINGER_MS` changes how long the server stays, and `LOCAL_ANSWER_MS` how long the command waits for its answer (10 seconds); all are for tests.

`e2e/parity.e2e.ts` runs the built command and the Worker's bundle side by side, each with its own fake Wilma. It compares the instructions, every tool's definition, the answers to calls of every tool (also wrong ones) and the requests that reached Wilma. It doesn't compare a network failure, whose error text comes from Node.js or from Cloudflare.

## Runs in Finland

Some cities' Wilmas (Helsinki, Vantaa, Turku…) are behind a Cloudflare rule that refuses requests reaching Cloudflare outside Finland. MCP requests come from the assistants' servers, mostly in the US, so a Worker would normally run there. Measured from Workers placed in three regions (`GET /token`, the step before any password is sent):

| Worker placement | Ran in | Helsinki | Vantaa | Espoo | Turku |
|---|---|---|---|---|---|
| `aws:us-east-1` | Ashburn | 403 | 403 | 200 | 403 |
| `aws:eu-central-1` | Frankfurt | 403 | 403 | 200 | 200 |
| `gcp:europe-north1` | Helsinki | 200 | 200 | 200 | 200 |

So `wrangler.jsonc` sets `"placement": { "mode": "targeted", "region": "gcp:europe-north1" }`. Cloudflare may still move a Worker during maintenance, and the client reads some 403s as "this Wilma doesn't show that". So every Wilma reply's `cf-ray` (which names the data center) is checked, and a reply through anything other than `WILMA_ALLOWED_COLOS` (default `HEL`) fails with "try again in a few minutes" instead of an empty answer. Wilma requests are only made from the Worker's `fetch` handler, never from the Durable Object or a cron job, because placement doesn't apply to those.

## Deploy from the command line

Needs a Cloudflare account and Node 22.19 or newer (for wrangler).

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
npx vitest run test/local         # only the local command, built first
npx playwright install chromium   # once
npm run test:e2e                  # browser tests of the sign-in pages (below)
```

`npm run test:e2e` runs the Worker as it deploys (wrangler's bundle in Miniflare, in memory) with a fake Wilma behind its outbound fetch and a fake chat app, and drives Chromium through the sign-in pages: connecting an app (with and without two-step verification, and already logged in), a one-time sign-in link, the sign-in cookie, the start page and Settings. It also checks that tool calls go on with the saved Wilma session, that a new one is saved, and that a call given up during a login leaves the others their answers. It also runs the local command through its own sign-in, and compares it with the Worker (above). Every page must load without a CSP violation or console error, and pass axe-core's WCAG 2.2 AA rules. Where Playwright's Chromium can't be installed, `E2E_CHROMIUM_PATH` points it at another Chromium build.

To try the local command by hand, build it and give it a folder of its own: `npm run build:local && WILMA_MCP_APP_DIR=/tmp/wilma node dist/local/index.js setup`. It then talks to the real Wilma you pick. The tests never do: `test/support/no-internet.mjs` is loaded into the command and sends every request to a fake one, or refuses it.

`.dev.vars.example` lists only `OWNER_PIN`, because the Deploy to Cloudflare form asks for every variable in it. `npm run dev` sets `WILMA_ALLOWED_COLOS` to empty with `--var` instead.

## Releases and auto-updates

- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/). release-please (`.github/workflows/release-please.yml`, node release type) opens a release pull request from them; merging it bumps `package.json`, writes `CHANGELOG.md` and tags `wilma-mcp-app-vX.Y.Z`.
- The same workflow then publishes the npm package, in two jobs. `package` checks out the released tag, tests the local command and packs it. `npm` only publishes that file: it's the one job allowed to publish, so it checks out and installs nothing. It uses npm's trusted publishing: on npmjs.com, the package's Settings name this repository and `release-please.yml` as its publisher, so no token is stored. To set it up: publish a first version by hand (npm has these Settings only for a package that exists), add the publisher with the action `npm publish` allowed, and release within 2 days, or npm drops the setting ([npm's rules](https://docs.npmjs.com/trusted-publishers)).
- Last, the job `registry` sends `server.json` to the [official MCP registry](https://registry.modelcontextprotocol.io), which other lists copy. It signs in with GitHub's own sign-in, so no token is stored. npm trusts the whole workflow file, so this job could publish there too: it runs only the registry's own tool, pinned by its checksum. The registry checks that `mcpName` in the npm package is the same name. The entry gives no `remotes`: a server's address is each family's own, and an entry with one looks like a hosted server. `glama.json` lets the maintainer claim the listing on Glama.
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

Every conversation with this server starts with about **8,800 tokens** of fixed context: the server instructions (2,504 characters; about 176 more, one line, while a copy's automatic updates are off) and the 33 tool definitions (28,600 characters; the largest are `wilma_apply_leave`, `wilma_send_message` and `wilma_answer_invitation`). Measured on a two-child family's real data (December 2026, sizes only), the trims in [aikarjal/wilmai#33](https://github.com/aikarjal/wilmai/pull/33) and [#34](https://github.com/aikarjal/wilmai/pull/34) took `wilma_list_news` from 9,263 to 4,032 characters, a week's `wilma_schedule` from 9,629 to 5,671 and `wilma_list_messages` from 7,106 to 4,969. Trims to shared JSON belong upstream, so the CLI and this server keep the same answers.

## Pages

The pages are for parents who don't know what a server is. `src/html.ts` has the design and the helpers, and `test/pages.test.ts` walks every page and checks each one (`test/pages.ts`):

- One question per page, few words, one main button, no technical words.
- Usable with a screen reader, a keyboard, large text and dark mode (WCAG 2.2 AA).
- Password managers can fill in and save the PIN and the Wilma login. All Workers of one Cloudflare account are one site to them, so a hidden user name says "PIN for Wilma". A form with a password has one button, because some managers press it by themselves.
- A pressed button says that its answer is on its way, and a second press sends nothing (`BUSY_SCRIPT` in `src/html.ts`, on every page with a form, allowed by the hash beside it; `e2e/busy.e2e.ts`). A button that waits for Wilma has words of its own: `takesLong`. It's only for the eyes: every form also works without the script, and the server handles two presses by itself.

`PAGES_OUT=pages.jsonl npx vitest run test/pages.test.ts` saves every page, to look at them together.

## Verification

- [x] Unit tests: vault sealing and lockout, RFC 6238 codes, the data-center check, school search, the tool list, invitation booking, the calendar, absence reports, answers and new messages, applications, the leave form and applying for leave.
- [x] Security review of the sign-in pages (December 2026). Fixed: parallel password guesses through a sign-in link, distributed PIN guessing, quota exhaustion, app matching by host alone, non-Wilma addresses, silent loss of the login on a key change.
- [x] Second security review (December 2026), after the Settings page. Fixed: a Disconnect undone by a racing token refresh (disconnected grant ids are now refused at `/mcp` and `/token`), no way out of the 24-hour PIN lockout (a new `OWNER_PIN` resets the counters), Forget leaving sign-in links and sign-ins in progress, a sign-in link usable without the PIN to guess the saved password, an open redirect on the OAuth error path, an app's self-chosen name in Settings, one key signing two kinds of value without a type, the PIN field's digits pattern, a missing Origin accepted, a 500 on non-form posts. Not changed: a server-wide cap on sign-in starts (it would let anyone block the owner's sign-ins).
- [x] TLA-ts models (December 2026) of the PIN limits, login budgets, one-time links, sign-in steps, tool logins, booking, Settings sessions and Disconnect, in `spec/` (`npm run check:models`, also in CI). They found: a link completing two sign-ins, a double click connecting an app twice, a wrong PIN bringing a finished sign-in back, a new login flagged rejected for the old password, parallel tool calls each trying a refused password, and a daily PIN limit that allowed bursts. Each is fixed, replayed against the real code in `test/races.test.ts`, and kept as a `BROKEN_` switch that the checker turns on to prove the model still catches it. A second run checked the models against the code and the fixes themselves. It found a new OWNER_PIN leaving open Settings pages working until the next PIN check, Forget losing to a sign-in or tool call in flight, a `/token` check that missed a Content-Type in capitals, and "Disconnected" shown while a racing refresh wrote the grant back. Those are fixed the same way, with four more models (12 in all).
- [x] Sign-in races read again (December 2026). Fixed: a click over the login limit ending a sign-in whose accepted login was still running, a late answer from Wilma undoing the two-step code step, "Which Wilma?" sent again logging in to the Wilma picked before, and OAuth errors sent to a known callback's address with a query of its own. Tests in `test/races.test.ts` and `e2e/redirect.e2e.ts`; each race has a `BROKEN_` switch.
- [x] The saved login and its session read again (December 2026), with three more models (15 in all). Fixed: on Cloudflare, a session renewed by a later request wasn't saved, so tools logged in again and again; a tool call went on as the account that a sign-in had just replaced; a logout while a tool call ran made the server give up a right password, as did a second login with the same two-step code; an answer with a printout didn't say which child's it is; 19 logins fit in the 15 minutes that allow 10; a load of the encryption key that failed once was kept; on Cloudflare, a tool call given up while Wilma answered its login left every later call in the same isolate without an answer; a message, answer or absence report was still sent after its call had been given up. Each has a test that fails without its fix. That Wilma refuses a code used before is what the client library says; we haven't seen it.
- [x] The models and the code read once more (December 2026), with three more models (18 in all). Fixed: a sign-in link opened before the first login went on without the PIN after a login had been saved, and could replace it; "Nothing was sent" about a message that Wilma had taken just before it ended the session; an answer to the two-step code that said neither yes nor no, such as a rate limit's page, made the server give up a right login (it now keeps it, and waits 10 minutes before it tries again, also after a 429 to the password; 30 seconds when Wilma was away); on Cloudflare, a tab closed while a new isolate loaded the encryption key left every page of that isolate failing. Each has a test that fails without its fix. We haven't seen a real Wilma answer a code in such a way.
- [x] Local workerd: setup page, OAuth discovery, registration, 401 without a token, PIN, school choice, browser binding.
- [x] Browser tests (Chromium, fake Wilma): connect, two-step code, already logged in, one-time link, the cookie renewed on every step, the expired page. Each fails against the two sign-in bugs of December 2026 (cookie set on the first page only; a redirect after the last form post).
- [x] A real Wilma login from the deployed Worker, connected from Muse (December 2026). Not yet tried: an account with two-step verification.
- [x] The tools with a real family's data, and answer sizes per tool (see Output size).
- [x] The local command against the fake Wilma (December 2026, macOS). On Node.js 26: the same tools, answers and requests as the Worker, and its sign-in and Settings pages in Chromium and WebKit. On 22.13 and 26: one server for several assistants, data kept over a crash, nothing left after `reset`, and links to private addresses refused.
- [ ] The local command with a real Wilma account, and on Windows.
- [ ] The local command and a deployed Worker on one Wilma account. Wilma allows one session per account ([wilma-client](https://www.npmjs.com/package/@wilm-ai/wilma-client) says so), so we expect them to take turns, with a new login at each switch.
- [ ] `wilma_calendar` on a real family's timetable, exams and invitations.
- [ ] `wilma_invitation_slots` and `wilma_answer_invitation` on a real invitation (none was open during the winter break).
- [ ] `wilma_send_reply` (a private answer) and `wilma_send_message` from this server on a real Wilma.
- [ ] `wilma_report_absence` on a real sick day. Nobody has sent Wilma's absence form for real yet (see [Writes](#writes)).
- [x] `wilma_applications` and `wilma_leave_form` on a real Wilma: Helsinki, in Finnish, 26 December 2026.
- [x] `wilma_applications` with an application that waits for its decision: Helsinki, 26 December 2026.
- [x] `wilma_apply_leave` on a real Wilma: Helsinki, in Finnish, 26 December 2026. It answered "done" from the saved form.
- [ ] `wilma_apply_leave` in another city, and when Wilma doesn't take the application.
- [ ] ChatGPT and Muse connected to the same Worker, sharing the session. Muse's return address is on the known list (`agent.meta.ai/api/hatch/oauth/callback`).
- [ ] The Deploy to Cloudflare button end to end, and the one-time auto-update step in a copy (needs the repository to be public).
- [ ] Free-plan limits: subrequests (50 per call) and CPU time on a family with several children.
