import { neon } from "@neondatabase/serverless";
import { env } from "cloudflare:workers";

/**
 * The one place the server talks to Neon.
 *
 * The Neon serverless driver sends each query over HTTPS. A Worker has no TCP
 * socket to spare and no connection pool to manage, so this is the right driver
 * for step 5: one request, one query, one fetch.
 *
 * Step 6 moves the same server to `pg` through Hyperdrive. Nothing outside this
 * file changes then, because both answer `query(text, params)` with `{ rows }`.
 * Keeping that promise here is the lesson: the rest of the server should not
 * know how the database is reached.
 */

export type QueryResult<T> = { rows: T[] };

type NeonClient = ReturnType<typeof neon>;

let client: NeonClient | undefined;

function connection(): NeonClient {
  if (!env.DATABASE_URL) {
    throw new Error(
      "DATABASE_URL is not set. Locally, put it in .dev.vars. " +
        "When deployed, run: npx wrangler secret put DATABASE_URL --name learn-mcp-step-05",
    );
  }
  return (client ??= neon(env.DATABASE_URL));
}

export const pool = {
  /**
   * Run one parameterized statement. Parameters are always sent separately from
   * the SQL text, never pasted into it, so a value can never become a statement.
   */
  async query<T = Record<string, unknown>>(
    text: string,
    params: unknown[] = [],
  ): Promise<QueryResult<T>> {
    const rows = (await connection().query(text, params)) as unknown as T[];
    return { rows };
  },
};
