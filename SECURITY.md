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
- The command for people's own computers (`src/local/`) and the npm package.
- The update workflow and the Deploy to Cloudflare setup.

## Out of scope

- Wilma itself (Visma), Cloudflare, and the chat apps (report to them).
- `@wilm-ai/wilma-client` and WilmAI's tool layer: report to
  [aikarjal/wilmai](https://github.com/aikarjal/wilmai) too, as this
  repository vendors part of it (`src/vendor/wilmai`).
- The owner's choice of a short PIN (4 characters is the minimum by design;
  the PIN limits are described in the README's Privacy section).

## On your own computer

`npx wilma-mcp-app` runs the same code without Cloudflare. What protects it:

- **Who can use it.** Any program that runs as you can start the command and
  use the Wilma login, as it can read your other files. So there is no OAuth
  and no list of connected apps. The data folder (`~/.wilma-mcp-app`) and the
  socket in it are open to your user account only.
- **What's stored.** The Wilma password, the authenticator key and the session
  are sealed, but the key is in the same file. That doesn't protect them from
  someone who can read the file. Deleted values are overwritten in the file;
  copies in backups are not.
- **The pages** answer on 127.0.0.1 only, and only under that name, so another
  website can't reach them through a name of its own. Forms must come from the
  page itself. Settings and changing the Wilma login need the PIN, with the
  same limits as on Cloudflare. All of the computer counts as one network
  there, so 5 wrong PINs lock everyone on it out for 15 minutes.
- **Other people with an account on the computer** can open the pages, but not
  without the PIN. Only someone with a one-time sign-in link can choose the
  first PIN.
- **Cookies** can't be marked `Secure`, because Safari doesn't keep such
  cookies for a plain `http://127.0.0.1` address. Browsers also send them to
  any other page on 127.0.0.1 that you open. The program behind such a page
  could use your open Settings for up to 15 minutes, or until you press
  **Close settings**.
- **Links in bulletins** to other sites are opened only at public addresses,
  checked for every redirect and on the address actually connected to. So a
  link can't reach your router, other devices at home, or programs on your
  computer.
- **Nothing is logged,** and no school data is written to disk.
- **Updates** come from npm each time an assistant starts the command. The
  package is published by this repository's release workflow, without a stored
  token, and npm shows which commit it was built from.

## How it's checked

Two security reviews (December 2026), TLA-ts models of the concurrent paths
(`spec/`, run in CI), unit tests including races replayed against the real
code (`test/races.test.ts`), and browser tests of the sign-in pages. See the
verification list in [docs/developers.md](docs/developers.md).
