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
- In `agent-data.ts`, `WilmaAccess.client()` is public instead of private: the Worker's write tools (`src/booking.ts`, `src/absence.ts`, `src/messaging.ts`) need a child's own client, as Wilma's write forms are per child. So do `src/applications.ts` and `src/leave.ts`, which read pages that the client doesn't know.
- In `mcp-tools.ts`, `attachmentResult` also answers whose file it is (`student`), as the message and news tools do: asked for a printout without the child's name, it gives the first child's who has that id. To be proposed upstream.
- In `mcp-tools.ts`, the instructions' line about the browser says to wait while the user uses Wilma there, instead of until they ask: assistants may use this server in routines.
- `mcp-tools.ts` already carries two changes proposed upstream and not yet merged there: shorter instructions and tool descriptions ([aikarjal/wilmai#33](https://github.com/aikarjal/wilmai/pull/33)) and shorter MCP answers ([aikarjal/wilmai#34](https://github.com/aikarjal/wilmai/pull/34): bulletins every child gets listed once under `shared`, lessons by day, no default values). When re-syncing, take upstream's version of those once it has them.

`downloads.ts` and `session-keys.ts` are unchanged; under `nodejs_compat` their
`node:` imports load, and the file-writing helper is never called.

Goal: drop this folder once WilmAI publishes a runtime-neutral tool layer.
