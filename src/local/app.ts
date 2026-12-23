/** What the host in this folder runs: this project's vault, pages and tools, the same as on Cloudflare. */
import pkg from "../../package.json" with { type: "json" };
import { Sealer } from "../crypto.js";
import { encryptionKey, vaultOf, type Env } from "../env.js";
import { page } from "../html.js";
import { createServer } from "../server.js";
import { checkSignInLink, createSignInLink } from "../signin-link.js";
import { site } from "../site.js";
import { WilmaVault } from "../vault-do.js";
import { LIMITS } from "../vault.js";
import { choosePinPage, isPinForm } from "./choose-pin.js";
import { fetchPublic } from "./public-fetch.js";

/** The server while it runs: its bindings and the address of its pages. */
export interface Running {
  env: Env;
  origin: string;
}

// Works whether or not the command is installed
const command = (what: string) => `npx ${pkg.name} ${what}`;
const sealer = (env: Env) => new Sealer(() => encryptionKey(env));

export const app = {
  name: pkg.name,
  version: pkg.version,
  /** Moves the data folder, for tests */
  dirVariable: "WILMA_MCP_APP_DIR",
  /** How long to stay after the last assistant or page: a sign-in page works this long */
  lingerMs: LIMITS.signInMs,
  classes: { WilmaVault },

  env: (namespace: (className: string) => unknown, pin?: string) =>
    ({
      VAULT: namespace("WilmaVault"),
      ...(pin && { OWNER_PIN: pin }),
      // Not a Cloudflare data center
      WILMA_ALLOWED_COLOS: "",
      LOCAL: { reset: command("reset"), fetchPublic: (url: URL) => fetchPublic(url) },
      // Without OAUTH_KV and OAUTH_PROVIDER: only this computer's user can start the command, so there's no OAuth
    }) as unknown as Env,
  setPin: (env: Env, pin: string) => void (env.OWNER_PIN = pin),

  /** Where the owner logs in to Wilma; null when too many links were made in the last hour. */
  setupUrl: ({ env, origin }: Running) => createSignInLink(vaultOf(env), sealer(env), origin),

  pages:
    ({ env }: Running, choosePin: (pin: string) => boolean) =>
    async (request: Request): Promise<Response> => {
      const { pathname, searchParams } = new URL(request.url);
      if (pathname === "/") return new Response(null, { status: 302, headers: { Location: "/settings" } });
      // The PIN form also when it comes second, to say that there is a PIN already
      if (env.OWNER_PIN && !(pathname === "/signin" && (await isPinForm(request)))) return site(request, env);
      if (pathname !== "/signin") return notSetUp();
      // Other users of this computer reach 127.0.0.1 too: only who has a sign-in link chooses the PIN
      const link = await checkSignInLink(vaultOf(env), sealer(env), searchParams.get("t") ?? "");
      return link ? choosePinPage(request, choosePin) : site(request, env);
    },

  server: ({ env, origin }: Running) => createServer(pkg.version, env, origin),
};

function notSetUp(): Response {
  return page({
    title: "Not set up yet",
    status: 404,
    body: `<h1>Not set up yet</h1><p>Run <code>${command("setup")}</code> in a terminal, or ask your assistant to log in to Wilma and open the link it gives you. There you choose your PIN and log in.</p>`,
  });
}
