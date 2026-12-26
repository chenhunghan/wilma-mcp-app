# wilma-mcp-app: an MCP server for Wilma, the Finnish school system

Ask your AI assistant about school. wilma-mcp-app is a free MCP server that connects **Claude, ChatGPT and Muse** to Wilma, the Finnish school system, so you can ask *"What do the kids have at school tomorrow?"* and get lessons, homework, exams, grades, messages and news for every child, plus a calendar of exams, days off the usual hours and booked times. It can also answer teachers, write to them, book a time for a parents' evening and report a sick day, each after you say yes. It runs as your own small server in your own free Cloudflare account. You set it up once with a button, and every assistant you connect shares one Wilma login. It can also run [on your own computer](#on-your-own-computer) instead, for the assistants you use there.

> Independent open-source project, not affiliated with Visma or the official Wilma service. Built on [WilmAI](https://github.com/aikarjal/wilmai) and [`@wilm-ai/wilma-client`](https://www.npmjs.com/package/@wilm-ai/wilma-client) (MIT).

**Suomeksi:** Kysy läksyistä, kokeista, lukujärjestyksestä ja Wilma-viesteistä tekoälyavustajaltasi, kuten ChatGPT:ltä tai Claudelta. Palvelin on maksuton, ja otat sen itse käyttöön omalla Cloudflare-tililläsi tai tietokoneellasi. Epävirallinen: se ei ole Visman tekemä eikä hyväksymä. Ohjeet ovat englanniksi.

## What you need

- A free [Cloudflare](https://dash.cloudflare.com/sign-up) account.
- A free [GitHub](https://github.com/signup) account. Cloudflare copies wilma-mcp-app into it, and your server deploys from that copy.
- Your Wilma username and password.

## Deploy

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/chenhunghan/wilma-mcp-app)

1. Click **Deploy to Cloudflare** and sign in to Cloudflare, or sign up.
2. Connect GitHub when Cloudflare asks. Tick **Create private Git repository**.
3. Leave the project name, the KV namespace, **WILMA_ALLOWED_COLOS** (`HEL`, the Helsinki check) and the build and deploy commands as they are.
4. Enter **OWNER_PIN**: a PIN only you know, at least 4 characters. This is the only field you fill in. You enter the PIN each time you connect an assistant.
5. Click **Deploy**. When it finishes, open your server's address, `https://wilma-mcp-app.<you>.workers.dev`. It asks which assistant you use and takes you through the rest, one step at a time.

Never type your PIN or your Wilma password into a chat. They go only on your server's own pages.

## Connect your assistant

Your server's page shows you the steps for your assistant, one at a time. You can connect as many assistants as you like. They share one Wilma login and one Wilma session.

- **Muse:** copy the Muse prompt from your server's page and paste it into Muse. It looks like this:

  ```text
  Install wilma-mcp-app. My Worker is https://wilma-mcp-app.<you>.workers.dev. Follow https://wilma-mcp-app.<you>.workers.dev/muse.md for the setup.
  ```

  Your server serves the setup guide at `/muse.md`. Muse reads it and connects.
- **ChatGPT:** open [chatgpt.com/plugins](https://chatgpt.com/plugins), press **+** and **Add custom MCP server**, and paste your address, `https://wilma-mcp-app.<you>.workers.dev/mcp`. Whether your plan allows it is up to OpenAI.
- **Claude:** open [claude.ai/customize/connectors](https://claude.ai/customize/connectors), press **+ Add** and **Add custom connector**, and paste the same address.

A page then opens on your server. It asks for your PIN, your city or school, and your Wilma username and password, one at a time. If your Wilma account uses two-step verification, it asks for a code too, or for the authenticator setup key, so it never asks again. The next assistant you connect needs only the PIN.

Your password manager can fill in and remember all of these (iPhone, Android, 1Password and others). It keeps the PIN under the name "PIN for Wilma".

## Turn on automatic updates (one time)

Cloudflare's copy of wilma-mcp-app leaves out the update job. Add it once:

1. In Cloudflare, open your Worker and find the build log of the first deploy (*Workers & Pages → wilma-mcp-app → Deployments*).
2. Find **"One-time step to turn on auto-updates"** and open its link. GitHub opens with the file filled in.
3. Click **Commit changes**.

Until you do, your assistant reminds you once with a short link on your own server that opens the same GitHub page.

From then on your copy checks for a new release every day, and Cloudflare redeploys your server. (Turned on in version 0.4.0 or earlier? Then it checks on Mondays; [SECURITY.md](SECURITY.md) says how to change that.) Your PIN, your saved Wilma login and your connected assistants stay as they are. To update right away: GitHub → your copy → *Actions* → **Update wilma-mcp-app** → *Run workflow*.

## On your own computer

You can run wilma-mcp-app on your own computer instead of Cloudflare. This suits assistants that run on that computer, such as Claude Desktop, Claude Code and Codex. It has the same tools and gives the same answers. You need [Node.js](https://nodejs.org) 22.13 or newer, and no Cloudflare or GitHub account.

1. Add it to your assistant:
   - **Claude Desktop:** go to *Settings → Developer → Edit Config*, add this to the file, and start Claude again:

     ```json
     {
       "mcpServers": {
         "wilma": { "command": "npx", "args": ["-y", "wilma-mcp-app"] }
       }
     }
     ```
   - **Claude Code:** run `claude mcp add --scope user wilma -- npx -y wilma-mcp-app`
   - **Codex:** run `codex mcp add wilma -- npx -y wilma-mcp-app`
   - **Any other app:** add an MCP server that runs the command `npx -y wilma-mcp-app`.
2. Run `npx wilma-mcp-app setup` in a terminal, or ask your assistant to log in to Wilma. A page opens in your browser. Choose a PIN there, at least 4 characters, and log in to Wilma.

What differs from the Cloudflare version:

- **It works while your computer is on and awake,** and only for assistants on that computer. Muse, and ChatGPT and Claude in the browser or on your phone, need the Cloudflare version.
- **Its pages open only on that computer.** Open a sign-in link there, not on your phone. Your assistant can give you the address of Settings.
- **Your Wilma login is stored on your computer,** in the folder `.wilma-mcp-app` in your home folder. Anyone who can use your account on the computer can use it.
- **`npx wilma-mcp-app reset` deletes the PIN and the Wilma login.** Use it if you forget the PIN, then log in to Wilma again. Use it also before you stop using wilma-mcp-app.
- **It updates itself.** `npx` gets the newest version when your assistant starts it. The new version takes over once every assistant that uses wilma-mcp-app has been closed.
- **It reaches Wilma from your own network.** Some cities' Wilmas refuse connections from outside Finland, so it may not work there while you travel or use a VPN.
- **Use one of the two versions, not both.** Wilma allows one session per account, so two copies would keep ending each other's session. We expect each to log in again by itself, but if Wilma asks you for a two-step code, it would ask again after every switch. We haven't tried this.

Every change is tested on Linux, and it has been tried on macOS. It should work on Windows, but nobody has tried it there yet.

## Settings

Your server has a Settings page at `/settings`, behind your PIN. There you can see and disconnect your assistants, log in to another Wilma account, log out of Wilma, and delete the saved Wilma login. Your assistant can give you its address.

## FAQ

**Is there an MCP server for Wilma?** Yes, this is one. It's built on [WilmAI](https://github.com/aikarjal/wilmai), which has its own for your computer. This one can also run on Cloudflare, so it works on the web and on your phone too.

**How do I ask ChatGPT or Claude about Wilma?** Deploy your server, connect your assistant, and ask in your own words: *"What homework is there for tomorrow?"*, *"When is the next maths exam?"*, *"Is there anything new from the teacher?"*

**Can it tell me things without my asking?** Yes, if your assistant can run routines. Ask it for one, such as *"Every evening, tell me about tomorrow's lessons, homework and exams."* The server does nothing in Wilma by itself: it reads Wilma only when an assistant asks it to, and that can be a routine you've set up. Assistants are told to look on their own and to point out what matters. Anything sent to the school still needs your yes each time.

**What does it cost?** The server is free and open source, and Cloudflare's free plan is enough. Whether your assistant's plan lets you add your own MCP server is up to the company behind it.

**I forgot my PIN.** In the Cloudflare dashboard, open your Worker → *Settings → Variables and Secrets*, and change `OWNER_PIN`. Assistants that are already connected keep working. A new PIN also ends a lockout after too many wrong PINs, and closes open Settings pages. On your own computer, run `npx wilma-mcp-app reset` instead, and log in to Wilma again.

**My Wilma password changed, or Wilma asks for a two-step code.** Your assistant gives you a one-time sign-in link. Open it and log in on your server's page. The link works for 15 minutes. You never need to reconnect the assistant.

**I want to use another Wilma account.** Open `/settings`, then *Wilma login → Log in again*.

**Wilma logged me out in my browser.** Wilma allows one session per account. When your server logs in to Wilma, Wilma logs you out in the browser. Ask your assistant to "log out of Wilma" to end the server's session, then use Wilma in the browser. A routine that runs meanwhile logs you out again.

**Can it change things in Wilma?** Yes, a few things, each only after you say yes:

- **Event invitations**, such as parents' evenings and learning discussions. Your assistant shows you the free times, and books, cancels or declines only after you choose.
- **Absence reports** ("Ilmoita poissaolosta"). Your assistant tells you the day Wilma will report and the reasons your school offers, then reports it. Wilma picks the day, not the assistant: today until 12:00, tomorrow after that.
- **Leave known in advance**, such as a trip, if your school's form is the one used in Helsinki ("Lyhytaikainen poissaolo koulutyöstä"). Your assistant shows you the form, the days, the reason and the guardian's name, then sends the application. For siblings it shows all the applications together, asks once, and sends one for each. The school decides. This has worked in Helsinki, in Finnish (December 2026). Still look in Wilma after your first one, above all in another city. For a second application for the same child on the same day, your assistant first asks you to look in Wilma, so that nothing is sent twice.
- **Answers to messages.** Your assistant shows you the text and who will see it, because Wilma decides: an ordinary message gets a private answer to its sender, while in an open discussion everyone on the thread sees your answer.
- **New messages** to your child's teachers, the class teacher, "all teachers" groups or the other guardians, from Wilma's own list for your child. Your assistant shows you the recipients as Wilma names them, the subject and the text first.

Apps ask you before each one, and your server sends each once, never again on its own. Everything else is read-only.

**Can it show our applications and the school's decisions?** Yes, from Wilma's page *Hakemukset ja päätökset*, and which applications Wilma offers. For leave it can also apply (see above); for anything else you apply in Wilma yourself. This was made from Helsinki's pages. If your Wilma looks different, your assistant says that it didn't understand the page.

**Some schools don't answer.** Some cities' Wilmas answer only from Cloudflare's data center in Helsinki. Your server is set to run there. If Cloudflare moves it for a while, the assistant says to try again in a few minutes.

## Privacy

This is about the Cloudflare version. [SECURITY.md](SECURITY.md#on-your-own-computer) says how your own computer differs.

- The Wilma password, the authenticator key and the session are sealed with AES-GCM in a Durable Object in **your** Cloudflare account. The password goes only to your school's Wilma: the sign-in page accepts only `*.inschool.fi` addresses, where every listed Wilma is.
- With a saved authenticator key, the server holds both of your Wilma factors. Whoever controls your Cloudflare account or this Worker's code could log in as you. The generated encryption key sits in the same account, so it only protects against a leak of the stored data alone. Saving the key is optional: without it, you get a sign-in link whenever Wilma asks for a code.
- After an application for leave, the server also keeps when it was sent, with the child's number in Wilma, to hold back a second one. Deleting the Wilma login in Settings deletes that too.
- Sign-in limits: 5 wrong PINs per network lock that network out for 15 minutes. 50 wrong PINs from everyone together refuse every PIN for 24 hours from the first; connected apps keep working, and changing `OWNER_PIN` ends it. A sign-in link asks for the PIN too when a Wilma login is already saved, and links made before that login stop working. Wilma logins from the sign-in pages: 5 per sign-in or link, 10 per 15 minutes in all. After Wilma refuses the saved password, tools stop using it until you sign in again.
- A disconnected assistant is refused at once, even if it was renewing its access at that moment.
- Automatic updates install new releases from this repository. Whoever controls it could change the code that holds your Wilma password, so turn them on only if you trust it, and look at what changed in the release notes.
- Cloudflare stores no logs of this Worker (`observability` off); nothing logs requests, tool arguments or results.
- What the assistants read goes to their providers, as when you paste it into a chat.
- Wilma allows one session per account: when this server logs in, Wilma logs you out in your browser. Ask an assistant to log out of Wilma (`wilma_logout`) to use it in the browser.

## Security

Found a security problem? Please report it privately, as [SECURITY.md](SECURITY.md) describes.

## For developers

How it works, the Finland placement measurements, local development, releases, upstream plans and the verification checklist are in [docs/developers.md](docs/developers.md).

## License

MIT. `src/vendor/wilmai` is MIT, copyright Antti Karjalainen (see its `LICENSE`).
