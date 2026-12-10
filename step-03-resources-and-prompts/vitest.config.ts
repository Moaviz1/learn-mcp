import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      // Reuse the Worker's real configuration, so the tests run the same
      // compatibility date and settings as `wrangler dev` and production.
      wrangler: { configPath: "./wrangler.jsonc" },
      // Step 1 has no remote-only bindings, so the tests need no network.
      remoteBindings: false,
    }),
  ],
});
