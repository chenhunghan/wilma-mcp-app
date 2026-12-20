# wilma-mcp-app

A self-hosted remote MCP server on Cloudflare Workers that reads Finnish Wilma
school data. Parents deploy their own copy; the README is written for them,
`docs/developers.md` for developers.

## Commands

- `npm run check`: TypeScript, also for `e2e/`
- `npm test`: unit tests (vitest), including `test/races.test.ts`
- `npm run test:e2e`: browser tests (Playwright, Miniflare, a fake Wilma)
- `npm run check:models`: TLA-ts models in `spec/` (Node 26)
- `npm run deploy`: wrangler deploy (the owner's Worker only)

## Rules

- Conventional commits (`feat:`, `fix:`, `docs:`, `test:`, `chore:`):
  release-please builds the changelog and releases from them.
- `src/vendor/wilmai` is copied from aikarjal/wilmai. Keep changes minimal and
  list every one in its README. Shared JSON shapes and tool behaviour belong
  upstream first.
- Changing code that a model in `spec/` names means changing that model too,
  and keeping its `BROKEN_` switches failing. A new race gets a replay test in
  `test/races.test.ts` that fails before the fix.
- Counters and limits in the vault run through `serial()`; a step that
  awaits crypto or the network lets other requests in.
- Never log, print or put in a URL a PIN, Wilma password, verification code,
  setup key, session or a family's school data. Measurements record sizes only.
- The 4-character PIN minimum is the owner's decision.
- Tools that change Wilma (`wilma_answer_invitation`, `wilma_report_absence`,
  `wilma_send_reply`, `wilma_send_message`) go through `src/writes.ts`: `WRITE_ANNOTATIONS`, an hourly budget per kind,
  and `writeError`. A send tool reads Wilma's form again, checks what the
  user agreed to against it, and never retries a write.
