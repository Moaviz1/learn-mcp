import { DatabaseSync } from "node:sqlite";
import { createAuth } from "./auth";

/**
 * The config only Better Auth's CLI loads.
 *
 * `npx auth generate` runs in Node and builds the schema by introspecting a
 * database. Cloudflare D1 can only be queried from inside a Worker, so the CLI
 * cannot see it. This file gives it an empty, in-memory SQLite database
 * instead, built from the same `createAuth` options the Worker uses. D1 is
 * SQLite too, so the CREATE TABLE statements the CLI writes are the schema the
 * Worker needs; `wrangler d1 migrations apply` then runs them against D1.
 *
 * Nothing imports this file except the CLI, so it is not in the Worker bundle.
 */
export const auth = createAuth({
  // A loopback origin is all Better Auth needs to build URLs here; the CLI
  // only reads the plugin list, not the public address.
  baseURL: "http://localhost:3000",
  // Any sufficiently long value. It signs nothing during generation.
  secret: "cli-only-secret-that-is-at-least-32-characters-long",
  database: new DatabaseSync(":memory:"),
  // Never called during generation: no token is minted, so no company lookup.
  findOrganizationId: async () => null,
});
