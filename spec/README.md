# Models

TLA-ts models of the parts of wilma-mcp-app where requests that arrive
together, or steps spread over time, could break a rule. TLA-ts turns each
file into TLA+ and checks every reachable state (`npm run check:models`, Node 26;
the checker fetches TLA-ts 0.0.23 itself, so parents' builds don't install it).

Each model is a small hand-written abstraction of the code it names, not the
code itself: when that code changes, change the model with it. Each model's
header names the tests that run the same steps against the real code.

Every `const BROKEN_… = false` switch puts back one bug, found by a model or by
reading the code (December 2026), or takes away one check. `scripts/check-models.mjs` checks that each model holds, and
that it fails with each switch turned on alone, so a model that checks
nothing can't pass.

Known and accepted (not modelled as rules):
- A tool-login turn lasts 30 s: a Wilma login stalled past that lets one more
  call try a password Wilma is about to refuse. So does one that Cloudflare
  ends, 30 s after the assistant gave the call up.
- Where the server has logged in before, its client keeps the password and
  takes no turn: after a change of password in Wilma, calls at the same time
  can try the old one once in each such place, besides the one with the turn.
  The same after an unclear answer to a two-step code, during its pause.
- After a login saved another way, a password that a sign-in link's page had
  already sent to Wilma still gets its answer there. It isn't saved.
- A sign-in step can renew a row that expired a moment before (it lasts one
  step longer).
- A teacher moving a slot within the second between the booking tool's check
  and the library's post books the moved time (the library doesn't recheck
  the start).
- Two booking calls at once for two slots can both post; Wilma decides.
- "5 Wilma logins per sign-in" are 5 in any 15 minutes: a sign-in that's used
  goes on for longer, and then gets more, also after a sixth was refused. The
  server-wide 10 in any 15 minutes still hold. The 5 per link don't renew:
  each still counts when the link ends.
- While an application for leave is on its way, a second call is told that
  nobody knows about it. A user who looks in Wilma at that moment, and says
  yes to another, can send two.
- A sign-in whose link another one used up stays stored, sealed, until its own
  15 minutes are over.
