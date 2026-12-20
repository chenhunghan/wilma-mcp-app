# Models

TLA-ts models of the parts of wilma-mcp-app where requests that arrive
together, or steps spread over time, could break a rule. TLA-ts turns each
file into TLA+ and checks every reachable state (`npm run check:models`, Node 26;
the checker fetches TLA-ts 0.0.23 itself, so parents' builds don't install it).

Each model is a small hand-written abstraction of the code it names, not the
code itself: when that code changes, change the model with it. The tests in
`test/races.test.ts` replay the same steps against the real code.

Every `const BROKEN_… = false` switch puts back one bug that a model found
(December 2026). `scripts/check-models.mjs` checks that each model holds, and
that it fails with each switch turned on alone, so a model that checks
nothing can't pass.

Known and accepted (not modelled as rules):
- A teacher moving a slot within the second between the booking tool's check
  and the library's post books the moved time (the library doesn't recheck
  the start).
- Two booking calls at once for two slots can both post; Wilma decides.
- "5 Wilma logins per sign-in" renews after 15 minutes while the sign-in is
  used; the server-wide 10 per 15 minutes still holds.
