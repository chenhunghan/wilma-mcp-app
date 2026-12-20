import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "cloudflare:workers": new URL("./test/stubs/cloudflare-workers.ts", import.meta.url).pathname },
  },
  test: {
    include: ["test/**/*.test.ts"],
    // The provider's own import of cloudflare:workers must go through the alias too
    server: { deps: { inline: [/workers-oauth-provider/] } },
  },
});
