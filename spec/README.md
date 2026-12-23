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
  call try a password Wilma is about to refuse.
- A sign-in step can renew a row that expired a moment before (it lasts one
  step longer).
- A teacher moving a slot within the second between the booking tool's check
  and the library's post books the moved time (the library doesn't recheck
  the start).
- Two booking calls at once for two slots can both post; Wilma decides.
- "5 Wilma logins per sign-in" renews after 15 minutes while the sign-in is
  used, also after a sixth was refused; the server-wide 10 per 15 minutes
  still holds. The 5 per link don't renew: their count outlasts the link.
- A sign-in whose link another one used up stays stored, sealed, until its own
  15 minutes are over.
