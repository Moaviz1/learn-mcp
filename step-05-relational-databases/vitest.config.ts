import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  // Better Auth's tables live in D1, so the test database needs the same
  // migration the local and deployed database get. Vitest runs the tests
  // inside the Workers runtime, which cannot read the file system, so the
  // migrations are read here in Node and passed in as a binding for the
  // setup file to apply.
  const migrations = await readD1Migrations(path.join(import.meta.dirname, "migrations"));

  return {
    resolve: {
      alias: {
        // The real @better-auth/sso bundles SAML/XML CJS deps (@xmldom/xmldom)
        // that the workerd test bundler cannot load. Wrangler (esbuild) handles
        // the real package for dev/deploy; tests do not exercise SSO flows.
        "@better-auth/sso": path.join(import.meta.dirname, "test/stubs/better-auth-sso.ts"),
      },
    },
    plugins: [
      cloudflareTest({
        // Reuse the Worker's real configuration, so the tests run the same
        // compatibility date and settings as `wrangler dev` and production.
        wrangler: { configPath: "./wrangler.jsonc" },
        // No step so far needs a remote-only binding, so tests need no network.
        remoteBindings: false,
        miniflare: {
          bindings: { TEST_MIGRATIONS: migrations },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/apply-migrations.ts"],
      // The first request in a fresh isolate now evaluates Better Auth and its
      // dependencies as well as the MCP handler, which can take longer than
      // Vitest's five second default. Later requests are fast.
      testTimeout: 30000,
      hookTimeout: 30000,
    },
  };
});
