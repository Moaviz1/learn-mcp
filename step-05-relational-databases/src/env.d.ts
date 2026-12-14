/**
 * Declarations for Better Auth secrets that are set via `wrangler secret put`
 * and stored in .dev.vars for local runs. These are NOT committed to git.
 */
export interface Env {
  /**
   * Better Auth signing secret. Set via:
   *   npx wrangler secret put BETTER_AUTH_SECRET --name learn-mcp-step-05
   * Local .dev.vars: BETTER_AUTH_SECRET=your-32-plus-character-secret
   */
  BETTER_AUTH_SECRET: string;
}