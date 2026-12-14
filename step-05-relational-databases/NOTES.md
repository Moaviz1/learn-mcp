Live MCP URL: https://learn-mcp-step-05.moaviz-siddique.workers.dev/mcp

## What this step does

Step 04 kept the notes in Workers KV. This step replaces that with **Neon Postgres** as the business database and keeps D1 for auth data only. The three notes tools and the `NOTES` binding are gone; the server now answers sales questions from a normalized schema.

The client, Stockroom, sent us their first customer's export: one year of sales as a single spreadsheet, one row per order line. The job was to take that mess through first, second and third normal form and then prove, with tools, that the normalized design gives one answer where the spreadsheet gave several.

Three read-only tools, all scoped to the signed-in user's company:

- `describe_schema` — tables, columns, keys, and this company's row counts.
- `answer_business_question` — one of ten named questions (`monthly_revenue`, `top_products`, `best_customers`, `revenue_by_category`, `orders_per_month`, `average_order_value`, `revenue_by_city`, `units_sold_by_product`, `repeat_customers`, `largest_orders`), each a fixed, parameterized query. The model picks the question; it never supplies SQL.
- `compare_designs` — runs the same question against the raw sheet and the normalized tables, then reports the differences and the anomalies the flat design causes.

## The raw sheet: `staging.flat_sales`

One row per order line, and every fact repeated on every row:

```text
org_id, order_id, line_no, order_date, customer_name, customer_email,
customer_city, product_name, category_name, unit_price, quantity, extra_products
```

192 rows for the demo year, and three problems planted in them on purpose:

1. **A cell with two products in it** — `extra_products = 'Portable Lamp, Desk Mat'`.
2. **One customer in two cities** — Ayesha Khan appears in Karachi and Lahore.
3. **One product at two prices** — A4 Notebook sold at 4.50 and then 5.25 from June.

## First normal form (1NF): every cell holds one value

The rule: no repeating groups, no lists inside a column.

The violation was `extra_products`. A report that groups by `product_name` counts `"Portable Lamp, Desk Mat"` as a product of its own, so the answer is wrong before anyone reads it.

The fix, in `db/migrations/0002_first_normal_form.sql`: one row per product line. The multi-product cell is split with `regexp_split_to_table`, and because the sheet never recorded a price for those extra products they are kept at `0.00` rather than inventing revenue. The row count goes from 192 to 194.

After 1NF the customer and product details are still repeated on every line of the same order — which is what 2NF fixes.

## Second normal form (2NF): no column depends on only part of the key

The rule: in a table with a composite key, every other column depends on the **whole** key.

`sales_1nf` had the key `(org_id, order_id, line_no)`, but `customer_name`, `customer_email` and `customer_city` depend only on the order. They were repeated on every line, and the second copy is exactly where the two-city customer came from.

The fix, in `0003_second_normal_form.sql`, splits order facts from line facts:

- `sales.orders` — one row per order, with the customer's details.
- `sales.order_lines` — one row per product line, with a foreign key to its order.

The foreign key is on `(org_id, order_id)`, so a line can never point at another company's order. `DISTINCT ON (org_id, order_id) ... ORDER BY ordered_at DESC` keeps the most recent copy when the sheet disagreed with itself.

## Third normal form (3NF): no column depends on another non-key column

The rule: every non-key column depends on the key, the whole key, and nothing but the key.

Two violations were left:

- `orders.customer_city` depends on `customer_email`, not on the order.
- `order_lines.category_name` depends on `product_name`, not on the line.

The fix, in `0004_third_normal_form.sql`, gives each fact its own table and points at them by id:

- `sales.customers` — the customer, once, with `UNIQUE (org_id, email)`.
- `sales.categories` — a category is its name and an id.
- `sales.products` — the product, with `category_id` and today's `list_price`.
- `sales.orders` — now holds `customer_id` instead of three copied customer columns.
- `sales.order_items` — `product_id`, `quantity` and `unit_price`.

**The copy we keep on purpose:** `order_items.unit_price` is not a normalization mistake. It is the price at the time of sale, and it must not change when the catalogue price changes. `products.list_price` is today's price; `order_items.unit_price` is what the customer was actually charged. That is also why `compare_designs` reports the same revenue for both designs: the money is recorded per line in both.

## ER diagram

Every table's primary key starts with `org_id`, so the same order id can exist in two companies without ever meeting. That is the tenant isolation this step sets up for step 7.

```mermaid
erDiagram
    CUSTOMERS ||--o{ ORDERS : places
    ORDERS ||--|{ ORDER_ITEMS : contains
    PRODUCTS ||--o{ ORDER_ITEMS : "sold as"
    CATEGORIES ||--o{ PRODUCTS : groups

    CUSTOMERS {
        text org_id PK
        text customer_id PK
        text name
        text email UK
        text city
    }
    CATEGORIES {
        text org_id PK
        text category_id PK
        text name UK
    }
    PRODUCTS {
        text org_id PK
        text product_id PK
        text name UK
        text category_id FK
        numeric list_price
    }
    ORDERS {
        text org_id PK
        text order_id PK
        date ordered_at
        text customer_id FK
    }
    ORDER_ITEMS {
        text org_id PK
        text order_id PK
        int line_no PK
        text product_id FK
        int quantity
        numeric unit_price
    }
```

`staging.flat_sales` sits outside this diagram on purpose: it is the untouched import, kept so `compare_designs` can show what the old design gets wrong.

## Row counts and the anomalies

`describe_schema` for the demo company reports: 8 customers, 6 categories, 10 products, 144 orders, 194 order items, and 192 rows in the flat sheet.

`compare_designs` reports the three anomalies in the flat sheet:

| Anomaly | Where | Why it matters |
| --- | --- | --- |
| A cell with two products | `extra_products` on the first order | A 1NF violation: `GROUP BY product_name` invents a product |
| One customer, two cities | Ayesha Khan: Karachi and Lahore | Update anomaly: which copy is true? |
| One product, two prices | A4 Notebook: 4.50 → 5.25 from June | Not an error — the price changed — but the sheet has no single catalogue price |

In the normalized design each of those facts has exactly one home, so there is only one answer.

## Migrations and the ledger

The numbered SQL files live in `db/migrations/` (separate from the D1 auth migrations in `migrations/`) and are applied by `scripts/migrate.mjs`:

- `0001_staging_flat_sales.sql` — the raw sheet, plus the planted anomalies
- `0002_first_normal_form.sql` — one value per cell
- `0003_second_normal_form.sql` — orders vs order lines
- `0004_third_normal_form.sql` — customers, categories, products, orders, order_items

Each file runs once, inside a transaction, and its name and SHA-256 checksum are recorded in `public.schema_migrations`. If an applied file is edited afterwards, the runner refuses to continue and says to add a new numbered file instead.

```bash
npm run db:migrate          # apply db/migrations/*.sql to the branch in DATABASE_URL
npm run db:seed -- <orgId>  # copy the demo company's sales into your own company
```

## How the Worker reaches Neon

The Worker talks to Neon with the Neon serverless driver (`@neondatabase/serverless`) over HTTPS, with the connection string held as a Wrangler secret (`DATABASE_URL`). All of it is in one file, `src/db.ts`, which exposes `query(text, params)` → `{ rows }`.

Step 6 replaces that file's insides with `pg` over Hyperdrive, which is the production path; nothing outside `src/db.ts` has to change, because the rest of the server only knows `query`.

Every query takes the company from the verified token (never from tool input) and passes it as `$1`, so no tool can be talked into reading another company's rows.

## Tests

`npm test` runs in the Workers runtime against the real Neon database:

- the three sales tools are published, read-only, and the notes tools are gone;
- `describe_schema` returns the tables, keys and row counts;
- `answer_business_question` returns hand-checked numbers (January 40, February 52);
- `compare_designs` finds all three anomalies and equal revenue on both designs;
- a second company with the same order ids sees **nothing** of the first company's data.

## Reflection (fill in, in your own words)

- What I learned:that normalization is not tidiness — each rule removed a specific wrong answer, and compare_designs could point at the cell, the city and the price that caused it.
- What was hard and how I got past it:the driver. pg needs a TCP socket and the Workers test runner could not load it, so I put all database access behind one query() function and used Neon's HTTP driver until step 6 brings Hyperdrive.
- What I will learn next on my own:row-level security and Hyperdrive, so one company's rows are enforced by Postgres itself and not only by my WHERE org_id = $1.
