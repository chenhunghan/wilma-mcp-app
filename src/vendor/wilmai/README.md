# Copied from WilmAI

These files are copied from [aikarjal/wilmai](https://github.com/aikarjal/wilmai)
`packages/wilma-cli/src` at commit `b4c6240` (wilma-cli 2.8.0), MIT licensed
(see `LICENSE`, copyright Antti Karjalainen). They're the CLI's MCP tool layer:
the same tools and the same JSON as `wilma mcp`.

Changes from upstream, kept as small as possible so they're easy to re-sync:

- `@wilm-ai/wilma-client` → `@wilm-ai/wilma-client/core` (no Node-only code; the Worker sets its own transport).
- `@modelcontextprotocol/sdk` (v1) → `@modelcontextprotocol/server` (v2) in `mcp-tools.ts`'s type imports.
- In `mcp-tools.ts`, the two attachment tools' handlers take `save?: unknown` instead of `save?: boolean` (SDK v2 infers `unknown` for the conditionally added field; the handlers only test it for truthiness).
- `tenant-search.ts` gets the school list from the Worker's `tenants.ts` (the bundled `tenant_list.json`) instead of the client's Node-only `listTenants`.
- `session-store.ts` holds only the `SessionStore` interface; the store itself is the Worker's vault.

`downloads.ts` and `session-keys.ts` are unchanged; under `nodejs_compat` their
`node:` imports load, and the file-writing helper is never called.

Goal: drop this folder once WilmAI publishes a runtime-neutral tool layer.
