/**
 * Test-only stub for `@better-auth/sso`.
 *
 * The real package bundles SAML/XML CJS dependencies (@xmldom/xmldom) that the
 * Cloudflare vitest pool (workerd bundler) cannot load. Wrangler's esbuild
 * bundler handles the real package fine (used for dev/deploy). These tests do
 * not exercise SSO flows, so a minimal plugin-shaped stub is enough.
 */
export function sso() {
  return { id: "sso", endpoints: {}, hooks: {} } as never;
}
