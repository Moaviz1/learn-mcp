// Copy the demo company's data into a real company, so the signed-in user sees
// orders when the tools run.
//
// The migrations load a year of sales for org_id = 'demo'. A signed-in user
// belongs to their own company, and the tools scope every query to that
// company, so without this copy their reports would be empty. This is also the
// first taste of tenant isolation: two companies can hold the same order ids,
// because every key starts with org_id.
//
// Usage: npm run db:seed -- <orgId>
// Get the orgId from the whoami tool.

import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";

const root = path.resolve(import.meta.dirname, "..");
const DEMO = "demo";

function readDevVar(name) {
  const file = path.join(root, ".dev.vars");
  if (!fs.existsSync(file)) return undefined;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match && match[1] === name) return match[2].trim();
  }
  return undefined;
}

const orgId = process.argv[2];
if (!orgId) {
  console.error("Usage: npm run db:seed -- <orgId>   (the whoami tool shows it)");
  process.exit(1);
}
if (orgId === DEMO) {
  console.error("The demo company is already seeded; pass a real company id.");
  process.exit(1);
}

const connectionString = process.env.DATABASE_URL ?? readDevVar("DATABASE_URL");
if (!connectionString || connectionString.includes("abc123")) {
  console.error("DATABASE_URL is missing or still the placeholder. See .dev.vars.example.");
  process.exit(1);
}

const client = new Client({ connectionString });

try {
  await client.connect();

  const existing = await client.query(
    "SELECT count(*)::int AS n FROM sales.customers WHERE org_id = $1",
    [orgId],
  );
  if (existing.rows[0].n > 0) {
    console.log(`Company ${orgId} already has sales data; nothing to do.`);
  } else {
    await client.query("BEGIN");

    // Copy in dependency order: the raw sheet first (for compare_designs), then
    // each normalized table after the table it points at.
    await client.query(
      `INSERT INTO staging.flat_sales
         (org_id, order_id, line_no, order_date, customer_name, customer_email,
          customer_city, product_name, category_name, unit_price, quantity, extra_products)
       SELECT $1, order_id, line_no, order_date, customer_name, customer_email,
              customer_city, product_name, category_name, unit_price, quantity, extra_products
       FROM staging.flat_sales WHERE org_id = $2`,
      [orgId, DEMO],
    );

    await client.query(
      `INSERT INTO sales.customers (org_id, customer_id, name, email, city)
       SELECT $1, customer_id, name, email, city
       FROM sales.customers WHERE org_id = $2`,
      [orgId, DEMO],
    );

    await client.query(
      `INSERT INTO sales.categories (org_id, category_id, name)
       SELECT $1, category_id, name
       FROM sales.categories WHERE org_id = $2`,
      [orgId, DEMO],
    );

    await client.query(
      `INSERT INTO sales.products (org_id, product_id, name, category_id, list_price)
       SELECT $1, product_id, name, category_id, list_price
       FROM sales.products WHERE org_id = $2`,
      [orgId, DEMO],
    );

    await client.query(
      `INSERT INTO sales.orders (org_id, order_id, ordered_at, customer_id)
       SELECT $1, order_id, ordered_at, customer_id
       FROM sales.orders WHERE org_id = $2`,
      [orgId, DEMO],
    );

    await client.query(
      `INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
       SELECT $1, order_id, line_no, product_id, quantity, unit_price
       FROM sales.order_items WHERE org_id = $2`,
      [orgId, DEMO],
    );

    await client.query("COMMIT");
    console.log(`Copied the demo company's sales into ${orgId}.`);
  }
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
