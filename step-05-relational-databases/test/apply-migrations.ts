import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

/**
 * The test database starts empty and Better Auth refuses to run against a
 * schema it does not recognise, so apply the same migration the real database
 * gets. `applyD1Migrations` records what it has applied, so running this more
 * than once is safe.
 */
type TestEnv = {
  AUTH_DB: D1Database;
  TEST_MIGRATIONS: Array<{ name: string; queries: string[] }>;
};

const testEnv = env as unknown as TestEnv;

await applyD1Migrations(testEnv.AUTH_DB, testEnv.TEST_MIGRATIONS);
