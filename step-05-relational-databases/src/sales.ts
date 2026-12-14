import { pool } from "./db";

/**
 * The sales database, as the tools see it.
 *
 * Every query here is fixed SQL with one parameter: the caller's company. The
 * model chooses *which* named question to ask, never the SQL. That is the
 * promise this step makes: the tool can answer ten known questions exactly, and
 * cannot be talked into reading another company's rows or dropping a table.
 */

export type SalesRow = Record<string, string | number | null>;

type Question = {
  description: string;
  sql: string;
};

/** Ten named questions, each a fixed, parameterized query scoped by org_id. */
export const BUSINESS_QUESTIONS = {
  monthly_revenue: {
    description: "Revenue per month for the months with sales, oldest first.",
    sql: `SELECT to_char(date_trunc('month', o.ordered_at), 'YYYY-MM') AS month,
                 round(sum(i.quantity * i.unit_price)::numeric, 2)::float8 AS revenue,
                 count(DISTINCT o.order_id)::int AS orders
          FROM sales.orders o
          JOIN sales.order_items i
            ON i.org_id = o.org_id AND i.order_id = o.order_id
          WHERE o.org_id = $1
          GROUP BY 1
          ORDER BY 1`,
  },
  top_products: {
    description: "The five products with the most revenue.",
    sql: `SELECT p.name AS product,
                 c.name AS category,
                 sum(i.quantity)::int AS units,
                 round(sum(i.quantity * i.unit_price)::numeric, 2)::float8 AS revenue
          FROM sales.order_items i
          JOIN sales.products p
            ON p.org_id = i.org_id AND p.product_id = i.product_id
          JOIN sales.categories c
            ON c.org_id = p.org_id AND c.category_id = p.category_id
          WHERE i.org_id = $1
          GROUP BY p.name, c.name
          ORDER BY revenue DESC, product
          LIMIT 5`,
  },
  best_customers: {
    description: "The five customers with the most revenue.",
    sql: `SELECT cu.email AS customer,
                 cu.name AS name,
                 cu.city AS city,
                 count(DISTINCT o.order_id)::int AS orders,
                 round(sum(i.quantity * i.unit_price)::numeric, 2)::float8 AS revenue
          FROM sales.customers cu
          JOIN sales.orders o
            ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
          JOIN sales.order_items i
            ON i.org_id = o.org_id AND i.order_id = o.order_id
          WHERE cu.org_id = $1
          GROUP BY cu.email, cu.name, cu.city
          ORDER BY revenue DESC, customer
          LIMIT 5`,
  },
  revenue_by_category: {
    description: "Revenue per product category, largest first.",
    sql: `SELECT c.name AS category,
                 round(sum(i.quantity * i.unit_price)::numeric, 2)::float8 AS revenue
          FROM sales.order_items i
          JOIN sales.products p
            ON p.org_id = i.org_id AND p.product_id = i.product_id
          JOIN sales.categories c
            ON c.org_id = p.org_id AND c.category_id = p.category_id
          WHERE i.org_id = $1
          GROUP BY c.name
          ORDER BY revenue DESC, category`,
  },
  orders_per_month: {
    description: "How many orders were placed each month.",
    sql: `SELECT to_char(date_trunc('month', ordered_at), 'YYYY-MM') AS month,
                 count(*)::int AS orders
          FROM sales.orders
          WHERE org_id = $1
          GROUP BY 1
          ORDER BY 1`,
  },
  average_order_value: {
    description: "The average value of an order, in one number.",
    sql: `SELECT round(avg(order_total)::numeric, 2)::float8 AS average_order_value,
                 count(*)::int AS orders
          FROM (
            SELECT o.order_id, sum(i.quantity * i.unit_price) AS order_total
            FROM sales.orders o
            JOIN sales.order_items i
              ON i.org_id = o.org_id AND i.order_id = o.order_id
            WHERE o.org_id = $1
            GROUP BY o.order_id
          ) per_order`,
  },
  revenue_by_city: {
    description: "Revenue per customer city, largest first.",
    sql: `SELECT cu.city AS city,
                 count(DISTINCT o.order_id)::int AS orders,
                 round(sum(i.quantity * i.unit_price)::numeric, 2)::float8 AS revenue
          FROM sales.customers cu
          JOIN sales.orders o
            ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
          JOIN sales.order_items i
            ON i.org_id = o.org_id AND i.order_id = o.order_id
          WHERE cu.org_id = $1
          GROUP BY cu.city
          ORDER BY revenue DESC, city`,
  },
  units_sold_by_product: {
    description: "The five products with the most units sold.",
    sql: `SELECT p.name AS product,
                 sum(i.quantity)::int AS units
          FROM sales.order_items i
          JOIN sales.products p
            ON p.org_id = i.org_id AND p.product_id = i.product_id
          WHERE i.org_id = $1
          GROUP BY p.name
          ORDER BY units DESC, product
          LIMIT 5`,
  },
  repeat_customers: {
    description: "Customers who ordered more than once, most orders first.",
    sql: `SELECT cu.name AS customer,
                 cu.email AS email,
                 count(*)::int AS orders
          FROM sales.orders o
          JOIN sales.customers cu
            ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
          WHERE o.org_id = $1
          GROUP BY cu.name, cu.email
          HAVING count(*) > 1
          ORDER BY orders DESC, customer
          LIMIT 10`,
  },
  largest_orders: {
    description: "The five most valuable orders.",
    sql: `SELECT o.order_id AS order_id,
                 o.ordered_at::text AS ordered_at,
                 cu.name AS customer,
                 round(sum(i.quantity * i.unit_price)::numeric, 2)::float8 AS order_total
          FROM sales.orders o
          JOIN sales.customers cu
            ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
          JOIN sales.order_items i
            ON i.org_id = o.org_id AND i.order_id = o.order_id
          WHERE o.org_id = $1
          GROUP BY o.order_id, o.ordered_at, cu.name
          ORDER BY order_total DESC, order_id
          LIMIT 5`,
  },
} satisfies Record<string, Question>;

export type BusinessQuestion = keyof typeof BUSINESS_QUESTIONS;

/** A tuple Zod can turn into an enum, in the same order as the object. */
export const QUESTION_NAMES = Object.keys(BUSINESS_QUESTIONS) as [
  BusinessQuestion,
  ...BusinessQuestion[],
];

/** Run one of the fixed questions for one company. */
export async function answerQuestion(
  orgId: string,
  question: BusinessQuestion,
): Promise<SalesRow[]> {
  const { rows } = await pool.query(BUSINESS_QUESTIONS[question].sql, [orgId]);
  return rows as SalesRow[];
}

// ---------------------------------------------------------------------------
// compare_designs
// ---------------------------------------------------------------------------

/**
 * The questions that can be asked of both designs. The flat copy is the
 * spreadsheet, the normalized copy is the sales tables, and the pairs are the
 * same question so the difference means something.
 */
export const COMPARABLE_QUESTIONS = {
  monthly_revenue: {
    description: "Revenue per month, flat sheet versus normalized tables.",
    key: "month",
    flatSql: `SELECT to_char(date_trunc('month', order_date), 'YYYY-MM') AS month,
                     round(sum(quantity * unit_price)::numeric, 2)::float8 AS revenue
              FROM staging.flat_sales
              WHERE org_id = $1
              GROUP BY 1
              ORDER BY 1`,
    sql: BUSINESS_QUESTIONS.monthly_revenue.sql,
  },
  top_products: {
    description: "Top products by revenue, flat sheet versus normalized tables.",
    key: "product",
    flatSql: `SELECT product_name AS product,
                     round(sum(quantity * unit_price)::numeric, 2)::float8 AS revenue
              FROM staging.flat_sales
              WHERE org_id = $1
              GROUP BY 1
              ORDER BY revenue DESC, product
              LIMIT 5`,
    sql: BUSINESS_QUESTIONS.top_products.sql,
  },
  best_customers: {
    description: "Top customers by revenue, flat sheet versus normalized tables.",
    key: "customer",
    flatSql: `SELECT customer_email AS customer,
                     round(sum(quantity * unit_price)::numeric, 2)::float8 AS revenue
              FROM staging.flat_sales
              WHERE org_id = $1
              GROUP BY 1
              ORDER BY revenue DESC, customer
              LIMIT 5`,
    sql: BUSINESS_QUESTIONS.best_customers.sql,
  },
  revenue_by_category: {
    description: "Revenue per category, flat sheet versus normalized tables.",
    key: "category",
    flatSql: `SELECT category_name AS category,
                     round(sum(quantity * unit_price)::numeric, 2)::float8 AS revenue
              FROM staging.flat_sales
              WHERE org_id = $1
              GROUP BY 1
              ORDER BY revenue DESC, category`,
    sql: BUSINESS_QUESTIONS.revenue_by_category.sql,
  },
} satisfies Record<string, { description: string; key: string; flatSql: string; sql: string }>;

export type ComparableQuestion = keyof typeof COMPARABLE_QUESTIONS;

export const COMPARABLE_NAMES = Object.keys(COMPARABLE_QUESTIONS) as [
  ComparableQuestion,
  ...ComparableQuestion[],
];

export type DesignDifference = {
  key: string;
  flat: number | null;
  normalized: number | null;
};

export type DesignAnomalies = {
  /** Cells that hold several products, the 1NF violation. */
  multiValueCells: Array<{ order_id: string; cell: string }>;
  /** Customers the spreadsheet gives more than one city. */
  customersWithSeveralCities: Array<{ customer: string; cities: string; count: number }>;
  /** Products the spreadsheet gives more than one price. */
  productsWithSeveralPrices: Array<{
    product: string;
    prices: number;
    lowest: number;
    highest: number;
  }>;
  flatLines: number;
  flatRevenue: number;
  normalizedLines: number;
  normalizedRevenue: number;
};

export type DesignComparison = {
  question: ComparableQuestion;
  key: string;
  flat: SalesRow[];
  normalized: SalesRow[];
  differences: DesignDifference[];
  anomalies: DesignAnomalies;
};

function numeric(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

/** The same question on both designs, plus the anomalies the flat copy causes. */
export async function compareDesigns(
  orgId: string,
  question: ComparableQuestion,
): Promise<DesignComparison> {
  const spec = COMPARABLE_QUESTIONS[question];

  const [flatResult, normalizedResult, multiValue, cities, prices, flatTotals, normalizedTotals] =
    await Promise.all([
      pool.query(spec.flatSql, [orgId]),
      pool.query(spec.sql, [orgId]),
      pool.query(
        `SELECT order_id, extra_products AS cell
         FROM staging.flat_sales
         WHERE org_id = $1 AND extra_products IS NOT NULL
         ORDER BY order_id
         LIMIT 5`,
        [orgId],
      ),
      pool.query(
        `SELECT customer_email AS customer,
                count(DISTINCT customer_city)::int AS count,
                string_agg(DISTINCT customer_city, ', ' ORDER BY customer_city) AS cities
         FROM staging.flat_sales
         WHERE org_id = $1
         GROUP BY customer_email
         HAVING count(DISTINCT customer_city) > 1
         ORDER BY customer_email`,
        [orgId],
      ),
      pool.query(
        `SELECT product_name AS product,
                count(DISTINCT unit_price)::int AS prices,
                min(unit_price)::float8 AS lowest,
                max(unit_price)::float8 AS highest
         FROM staging.flat_sales
         WHERE org_id = $1
         GROUP BY product_name
         HAVING count(DISTINCT unit_price) > 1
         ORDER BY product_name`,
        [orgId],
      ),
      pool.query(
        `SELECT count(*)::int AS lines,
                round(coalesce(sum(quantity * unit_price), 0)::numeric, 2)::float8 AS revenue
         FROM staging.flat_sales WHERE org_id = $1`,
        [orgId],
      ),
      pool.query(
        `SELECT count(*)::int AS lines,
                round(coalesce(sum(quantity * unit_price), 0)::numeric, 2)::float8 AS revenue
         FROM sales.order_items WHERE org_id = $1`,
        [orgId],
      ),
    ]);

  const flat = flatResult.rows as SalesRow[];
  const normalized = normalizedResult.rows as SalesRow[];

  // Diff by the question's key column, comparing the revenue each design
  // reports for it. A key missing from one side is shown as null, so the model
  // can say "the flat sheet has no row for this" instead of guessing.
  const key = spec.key;
  const flatByKey = new Map(flat.map((row) => [String(row[key]), numeric(row.revenue)]));
  const normalizedByKey = new Map(
    normalized.map((row) => [String(row[key]), numeric(row.revenue)]),
  );
  const keys = [...new Set([...flatByKey.keys(), ...normalizedByKey.keys()])].sort();

  const differences: DesignDifference[] = keys
    .map((k) => ({
      key: k,
      flat: flatByKey.has(k) ? (flatByKey.get(k) as number) : null,
      normalized: normalizedByKey.has(k) ? (normalizedByKey.get(k) as number) : null,
    }))
    .filter((d) => {
      if (d.flat === null || d.normalized === null) return true;
      return Math.abs(d.flat - d.normalized) >= 0.01;
    });

  return {
    question,
    key,
    flat,
    normalized,
    differences,
    anomalies: {
      multiValueCells: multiValue.rows as DesignAnomalies["multiValueCells"],
      customersWithSeveralCities:
        cities.rows as DesignAnomalies["customersWithSeveralCities"],
      productsWithSeveralPrices:
        prices.rows as DesignAnomalies["productsWithSeveralPrices"],
      flatLines: flatTotals.rows[0].lines as number,
      flatRevenue: flatTotals.rows[0].revenue as number,
      normalizedLines: normalizedTotals.rows[0].lines as number,
      normalizedRevenue: normalizedTotals.rows[0].revenue as number,
    },
  };
}

// ---------------------------------------------------------------------------
// describe_schema
// ---------------------------------------------------------------------------

export type TableDescription = {
  schema: string;
  table: string;
  columns: Array<{ name: string; type: string; nullable: boolean }>;
  keys: string[];
};

export type SchemaDescription = {
  tables: TableDescription[];
  rowCounts: Array<{ table: string; rows: number }>;
};

/** The tables, their columns and their keys, plus this company's row counts. */
export async function describeSchema(orgId: string): Promise<SchemaDescription> {
  const [columns, constraints, counts] = await Promise.all([
    pool.query<{
      table_schema: string;
      table_name: string;
      column_name: string;
      data_type: string;
      is_nullable: string;
      ordinal_position: number;
    }>(
      `SELECT table_schema, table_name, column_name, data_type, is_nullable, ordinal_position
       FROM information_schema.columns
       WHERE table_schema IN ('sales', 'staging')
       ORDER BY table_schema, table_name, ordinal_position`,
    ),
    pool.query<{
      schema_name: string;
      table_name: string;
      name: string;
      kind: string;
      definition: string;
    }>(
      `SELECT n.nspname AS schema_name,
              t.relname AS table_name,
              con.conname AS name,
              CASE con.contype
                WHEN 'p' THEN 'PRIMARY KEY'
                WHEN 'u' THEN 'UNIQUE'
                WHEN 'f' THEN 'FOREIGN KEY'
                WHEN 'c' THEN 'CHECK'
                ELSE con.contype::text
              END AS kind,
              pg_get_constraintdef(con.oid) AS definition
       FROM pg_constraint con
       JOIN pg_class t ON t.oid = con.conrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       WHERE n.nspname IN ('sales', 'staging')
         AND con.contype IN ('p', 'u', 'f', 'c')
       ORDER BY n.nspname, t.relname, con.conname`,
    ),
    pool.query<{ table_name: string; rows: number }>(
      `SELECT 'sales.customers' AS table_name, count(*)::int AS rows FROM sales.customers WHERE org_id = $1
       UNION ALL SELECT 'sales.categories', count(*)::int FROM sales.categories WHERE org_id = $1
       UNION ALL SELECT 'sales.products', count(*)::int FROM sales.products WHERE org_id = $1
       UNION ALL SELECT 'sales.orders', count(*)::int FROM sales.orders WHERE org_id = $1
       UNION ALL SELECT 'sales.order_items', count(*)::int FROM sales.order_items WHERE org_id = $1
       UNION ALL SELECT 'staging.flat_sales', count(*)::int FROM staging.flat_sales WHERE org_id = $1`,
      [orgId],
    ),
  ]);

  // The order a person reads them in: the design first, the raw sheet last.
  const tableOrder = [
    "sales.customers",
    "sales.categories",
    "sales.products",
    "sales.orders",
    "sales.order_items",
    "staging.flat_sales",
  ];

  const byTable = new Map<string, TableDescription>();
  for (const row of columns.rows) {
    const qualified = `${row.table_schema}.${row.table_name}`;
    let table = byTable.get(qualified);
    if (!table) {
      table = { schema: row.table_schema, table: row.table_name, columns: [], keys: [] };
      byTable.set(qualified, table);
    }
    table.columns.push({
      name: row.column_name,
      type: row.data_type,
      nullable: row.is_nullable === "YES",
    });
  }

  for (const row of constraints.rows) {
    const table = byTable.get(`${row.schema_name}.${row.table_name}`);
    if (table) table.keys.push(`${row.kind} ${row.name}: ${row.definition}`);
  }

  const tables = [...byTable.entries()]
    .sort(([a], [b]) => {
      const ai = tableOrder.indexOf(a);
      const bi = tableOrder.indexOf(b);
      return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi) || a.localeCompare(b);
    })
    .map(([, table]) => table);

  return {
    tables,
    rowCounts: counts.rows.map((row) => ({ table: row.table_name, rows: row.rows })),
  };
}

// ---------------------------------------------------------------------------
// Text shapes for the model
// ---------------------------------------------------------------------------

/** A small aligned table, so the text reply stays readable in any client. */
export function formatRows(rows: SalesRow[], maxRows = 12): string {
  if (rows.length === 0) return "(no rows)";

  const columns = Object.keys(rows[0]);
  const shown = rows.slice(0, maxRows);
  const cells = shown.map((row) =>
    columns.map((column) => {
      const value = row[column];
      if (value === null || value === undefined) return "";
      if (typeof value === "number") {
        return Number.isInteger(value) ? String(value) : value.toFixed(2);
      }
      return String(value);
    }),
  );

  const widths = columns.map((column, index) =>
    Math.max(column.length, ...cells.map((row) => row[index].length)),
  );

  const line = (values: string[]) =>
    values.map((value, index) => value.padEnd(widths[index])).join("  ").trimEnd();

  const header = line(columns);
  const divider = widths.map((width) => "-".repeat(width)).join("  ");
  const body = cells.map(line).join("\n");
  const more = rows.length > maxRows ? `\n(${rows.length - maxRows} more rows not shown)` : "";

  return `${header}\n${divider}\n${body}${more}`;
}

/** The schema as a short readable summary, table by table. */
export function formatSchema(schema: SchemaDescription): string {
  const counts = new Map(schema.rowCounts.map((row) => [row.table, row.rows]));

  const parts = schema.tables.map((table) => {
    const qualified = `${table.schema}.${table.table}`;
    const columns = table.columns
      .map((column) => `${column.name} ${column.type}${column.nullable ? "" : " NOT NULL"}`)
      .join(", ");
    const keys = table.keys.length > 0 ? `\n  keys: ${table.keys.join("\n        ")}` : "";
    return `${qualified} (${counts.get(qualified) ?? 0} rows)\n  columns: ${columns}${keys}`;
  });

  return parts.join("\n\n");
}
