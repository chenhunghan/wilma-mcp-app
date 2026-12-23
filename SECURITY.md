# Security

wilma-mcp-app holds a family's Wilma password and reads children's school
data, so security reports are welcome and handled first.

## Reporting a vulnerability

Use **Report a vulnerability** on this repository's *Security* tab (GitHub's
private vulnerability reporting). Please don't open a public issue for it.
Include what you found, the steps to reproduce it, and the version
(`wilma-mcp-app <version>` at the bottom of `/settings`). Never include a real
Wilma password, PIN, verification code or anyone's school data.

You get an answer within a week. Fixes ship as a release; servers with
automatic updates turned on pick it up within a day, or at once from
*Actions → Update wilma-mcp-app*. If you turned them on in version 0.4.0 or
earlier, your copy checks only on Mondays, because it can't change its own
workflow. For daily checks, replace its
`.github/workflows/update-wilma-mcp-app.yml` with the newer
`docs/update-wilma-mcp-app.yml`.

## In scope

- This repository's Worker: `/authorize`, `/signin`, `/settings`, `/mcp`,
  `/token`, `/register`, and the vault (`src/`).
- The update workflow and the Deploy to Cloudflare setup.

## Out of scope

- Wilma itself (Visma), Cloudflare, and the chat apps (report to them).
- `@wilm-ai/wilma-client` and WilmAI's tool layer: report to
  [aikarjal/wilmai](https://github.com/aikarjal/wilmai) too, as this
  repository vendors part of it (`src/vendor/wilmai`).
- The owner's choice of a short PIN (4 characters is the minimum by design;
  the PIN limits are described in the README's Privacy section).

## How it's checked

Two security reviews (December 2026), TLA-ts models of the concurrent paths
(`spec/`, run in CI), unit tests including races replayed against the real
code (`test/races.test.ts`), and browser tests of the sign-in pages. See the
verification list in [docs/developers.md](docs/developers.md).
