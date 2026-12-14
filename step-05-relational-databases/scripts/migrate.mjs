// Apply the numbered SQL files in db/migrations/ in order, once each.
//
// Why a small script instead of a framework: this step teaches what a migration
// is. The whole idea is a ledger table that records which files have run, and
// each file applied inside a transaction so a failure leaves nothing half-done.
//
// Usage: npm run db:migrate
// The connection string comes from DATABASE_URL, or from .dev.vars if the
// environment does not set it.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";

const root = path.resolve(import.meta.dirname, "..");
const migrationsDir = path.join(root, "db", "migrations");

function readDevVar(name) {
  const file = path.join(root, ".dev.vars");
  if (!fs.existsSync(file)) return undefined;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match && match[1] === name) return match[2].trim();
  }
  return undefined;
}

const connectionString = process.env.DATABASE_URL ?? readDevVar("DATABASE_URL");
if (!connectionString || connectionString.includes("abc123")) {
  console.error(
    "DATABASE_URL is missing or still the placeholder.\n" +
      "Put your Neon connection string in .dev.vars (see .dev.vars.example).",
  );
  process.exit(1);
}

const files = fs
  .readdirSync(migrationsDir)
  .filter((file) => file.endsWith(".sql"))
  .sort();

if (files.length === 0) {
  console.error(`No .sql files in ${migrationsDir}`);
  process.exit(1);
}

const client = new Client({ connectionString });

try {
  await client.connect();
  console.log(`Connected to ${new URL(connectionString).host}`);

  // The ledger lives outside the business schemas: it records work done on the
  // database, not business facts.
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      name       text PRIMARY KEY,
      checksum   text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  const { rows } = await client.query("SELECT name, checksum FROM public.schema_migrations");
  const applied = new Map(rows.map((row) => [row.name, row.checksum]));

  for (const file of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
    const checksum = createHash("sha256").update(sql).digest("hex");

    if (applied.has(file)) {
      if (applied.get(file) !== checksum) {
        console.error(
          `${file} was changed after it ran. Never edit an applied migration:\n` +
            "add a new numbered file with the fix instead.",
        );
        process.exitCode = 1;
      } else {
        console.log(`skip  ${file} (already applied)`);
      }
      continue;
    }

    console.log(`apply ${file}`);
    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query(
        "INSERT INTO public.schema_migrations (name, checksum) VALUES ($1, $2)",
        [file, checksum],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw new Error(`${file} failed: ${error.message}`);
    }
  }

  if (process.exitCode !== 1) console.log("Migrations are up to date.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
