# wilma-mcp-app

A self-hosted MCP server that reads Finnish Wilma school data. Parents run
their own copy, on Cloudflare Workers or on their own computer
(`npx wilma-mcp-app`); the README is written for them, `docs/developers.md`
for developers.

## Commands

- `npm run check`: TypeScript, also for `e2e/`
- `npm test`: unit tests (vitest), including `test/races.test.ts` and the
  built local command (`test/local/`)
- `npm run test:e2e`: browser tests (Playwright, Miniflare, a fake Wilma),
  and that both versions answer the same (`e2e/parity.e2e.ts`)
- `npm run build:local`: the npm package's command, `dist/local/index.js`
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
- Both versions have the same tools, texts and answers. A text that would be
  true for only one is reworded, not switched; `env.LOCAL` is for pages, PIN
  hints and cookies. A new tool gets a call in `e2e/parity.e2e.ts`.
- `src/local/` never imports `src/index.ts` or the OAuth library, and the
  Worker never imports `src/local/` (`test/local/package.test.ts`). The local
  server writes nothing to stdout or stderr: stdout belongs to MCP.
- Tests start the local command only with a temporary `WILMA_MCP_APP_DIR` and
  `test/support/no-internet.mjs`, so it can't reach a real Wilma.
- The 4-character PIN minimum is the owner's decision.
- Tools that change Wilma (`wilma_answer_invitation`, `wilma_report_absence`,
  `wilma_apply_leave`, `wilma_send_reply`, `wilma_send_message`) go through
  `src/writes.ts`: `WRITE_ANNOTATIONS`, an hourly budget per kind, and `writeError`. A send tool reads Wilma's form again, checks what the
  user agreed to against it, and never retries a write.
