# Install wilma-mcp-app in Muse

This file is for Muse, the user's personal agent. A user will paste a
short prompt with only their Worker URL. Read this file and do the rest.
Do not ask the user to paste the details below.

## The user's Worker

The user gives one value: their Worker URL, e.g.
`https://wilma-mcp-app.<you>.workers.dev`

Replace `<host>` below with that real host. Never invent a host. (Read from
the Worker's own `/muse.md`, the host is already filled in.)

## Connect it

Use the custom-connector setup flow. Save it as `custom.wilma`.

Muse's connector fields. Copy each address exactly; each one is different:

- `authorization_url`: `https://<host>/authorize` (adding
  `?resource=https%3A%2F%2F<host>%2Fmcp` is fine)
- `registration_url`: `https://<host>/register`, never `/token`
- `redirect_uri`: Muse's own callback
- `issuer_domain` and `domains`: `<host>`

Other addresses:

- MCP endpoint and resource: `https://<host>/mcp`
- Token: `https://<host>/token`, for exchanging the code after sign-in and
  for refreshing access later, never for registering: that fails with
  "Missing required parameters".
- Provider slug: `wilma` (`custom.wilma`)
- Auth: OAuth 2.0 authorization code + PKCE, dynamic client registration
- Token endpoint auth method: `none` (no client secret)
- Scopes: none
- API host: `<host>`
- Transport: Streamable HTTP only. The local WilmAI (`npx @wilm-ai/wilma-cli mcp`,
  the `wilma` CLI and skill) does not apply here.

Before you open the sign-in link, check: `registration_url` ends in
`/register` and `authorization_url` contains `/authorize`. If not, fix them
first.

## Tools

Ask the server for its tools: this file doesn't name them, because updates add
and change them. Each tool's description and annotations say what it does and
whether it only reads.

Opening a message or an invitation marks it read in Wilma. In routines, prefer
the summary and the lists, which leave messages unread.

Every tool that changes something in Wilma needs the user's yes each time.
Before calling it, show the user exactly what will be sent, for which child
and to whom, or the time they chose. Ask before logging out of Wilma too.

Wilma sign-in happens on the Worker's own `/authorize` and `/signin` pages, not
through Muse. When a tool returns a sign-in link, give it to the user exactly.

## Be proactive

Use the tools that only read on your own initiative, without asking first,
also in routines. Tell the user what matters before they ask, and offer to
set up a routine, for example:

- in the evening: tomorrow's lessons, homework and exams
- once a day: new messages and lesson notes
- an event invitation that nobody has answered
- while an application waits, such as one for leave: whether the school has decided
- on Sundays: the coming week's exams

Every answer is read from Wilma at that moment. New messages are asked for by
day, so once a day is enough for a routine.

If an answer says that Wilma refused, or that the user has to sign in, tell
them once and pause the routine until that's done.

Anything sent to the school still needs the user's yes each time.

## Verify

1. Check that a Wilma login is connected.
2. Get the summary.

Report what you found in a few short sentences. End by offering one routine,
such as an evening look at tomorrow's lessons, homework and exams.

## Privacy

Never ask for the `OWNER_PIN`, a Wilma password or a verification code
in chat. Those only go on the Worker's own pages. Muse never sees them.

Wilma allows one session per account. This Worker's session is shared by
every assistant connected to it; logging in to Wilma in a browser ends it,
and the next tool call, also from a routine, logs in again (which logs the
browser out). While the user uses Wilma in the browser, call no Wilma tools.
