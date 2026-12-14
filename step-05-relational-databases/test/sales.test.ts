import { env, exports } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAuth, orgClaimName, type Auth } from "../src/auth";
import { pool } from "../src/db";

const PROTOCOL_VERSION = "2026-07-28";

const ORIGIN = new URL(env.BETTER_AUTH_URL).origin;
/** The issuer Better Auth publishes and signs tokens with (base URL + base path). */
const ISSUER = `${ORIGIN}/api/auth`;
/** The audience every token must carry: the protected resource's own URL. */
const RESOURCE = `${ORIGIN}/mcp`;

/**
 * The database tests need a real Neon database. Until a connection string is
 * in .dev.vars they are skipped instead of failing, so the auth and protocol
 * tests still run. Once the migrations are applied they run for real.
 */
const DB_READY = !env.DATABASE_URL.includes("abc123");

type Caller = { userId: string; orgId: string; token: string };

let auth: Auth;
let owner: Caller;
let other: Caller;
let memberOfOwnerOrg: Caller;

async function mintToken(userId: string, orgId: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const { token } = await auth.api.signJWT({
    body: {
      payload: {
        sub: userId,
        azp: "vitest-client",
        scope: "openid profile email offline_access",
        iat: now,
        exp: now + 600,
        iss: ISSUER,
        aud: RESOURCE,
        [orgClaimName(ORIGIN)]: orgId,
      },
    },
  });
  return token;
}

async function signUp(label: string): Promise<Caller> {
  const { user } = await auth.api.signUpEmail({
    body: {
      email: `${label}-${crypto.randomUUID()}@example.com`,
      password: "correct-horse-battery-staple",
      name: label,
    },
  });

  const membership = await env.AUTH_DB.prepare(
    "SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1",
  )
    .bind(user.id)
    .first<{ organizationId: string }>();

  if (!membership) throw new Error("sign-up did not create a company");

  return {
    userId: user.id,
    orgId: membership.organizationId,
    token: await mintToken(user.id, membership.organizationId),
  };
}

async function addMember(orgId: string, userId: string, role: string): Promise<Caller> {
  await env.AUTH_DB.prepare(
    "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(crypto.randomUUID(), orgId, userId, role, new Date().toISOString())
    .run();

  return { userId, orgId, token: await mintToken(userId, orgId) };
}

/** A company the test owns, created in D1 without going through the browser. */
async function createCompany(userId: string): Promise<string> {
  const orgId = `test-${crypto.randomUUID()}`;
  const now = new Date().toISOString();

  await env.AUTH_DB.prepare(
    "INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)",
  )
    .bind(orgId, `Test company ${orgId}`, `slug-${orgId}`, now)
    .run();

  await env.AUTH_DB.prepare(
    "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(crypto.randomUUID(), orgId, userId, "admin", now)
    .run();

  return orgId;
}

beforeAll(async () => {
  auth = createAuth({
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    database: env.AUTH_DB,
    findOrganizationId: async (userId) => {
      const row = await env.AUTH_DB.prepare(
        "SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1",
      )
        .bind(userId)
        .first<{ organizationId: string }>();
      return row?.organizationId ?? null;
    },
  });

  owner = await signUp("owner");
  other = await signUp("other");
  const memberPerson = await signUp("member-person");
  memberOfOwnerOrg = await addMember(owner.orgId, memberPerson.userId, "member");
}, 60_000);

type JsonRpcResponse = {
  jsonrpc: string;
  id: number;
  result?: {
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
    tools?: Array<{ name: string; annotations?: Record<string, unknown> }>;
  };
  error?: { code: number; message: string; data?: unknown };
};

async function rpcRequest(
  id: number,
  method: string,
  params: Record<string, unknown> = {},
  token: string = owner.token,
): Promise<Response> {
  const name = params.name ?? params.uri;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    host: "localhost",
    "MCP-Protocol-Version": PROTOCOL_VERSION,
    "Mcp-Method": method,
  };

  if (token) headers.authorization = `Bearer ${token}`;
  if (typeof name === "string") headers["Mcp-Name"] = name;

  return exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "0.0.1" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

async function rpc(
  id: number,
  method: string,
  params: Record<string, unknown> = {},
  token?: string,
): Promise<JsonRpcResponse> {
  const response = await rpcRequest(id, method, params, token);
  expect(response.ok, `HTTP ${response.status}: ${await response.clone().text()}`).toBe(true);
  return readJsonRpc(response);
}

async function readJsonRpc(response: Response): Promise<JsonRpcResponse> {
  const contentType = response.headers.get("content-type") ?? "";
  const text = await response.text();

  if (contentType.includes("text/event-stream")) {
    const data = text
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => line.slice("data: ".length))
      .join("\n");
    return JSON.parse(data) as JsonRpcResponse;
  }

  return JSON.parse(text) as JsonRpcResponse;
}

type ToolResult = NonNullable<JsonRpcResponse["result"]>;

async function callTool(
  id: number,
  name: string,
  args: Record<string, unknown>,
  token?: string,
): Promise<ToolResult> {
  const payload = await rpc(id, "tools/call", { name, arguments: args }, token);
  expect(payload.error, JSON.stringify(payload.error)).toBeUndefined();
  expect(payload.result, "every tools/call must return a result").toBeDefined();
  return payload.result as ToolResult;
}

function textOf(result: ToolResult): string {
  return (result.content ?? []).map((block) => block.text ?? "").join("\n");
}

async function listTools(): Promise<Array<{ name: string; annotations?: Record<string, unknown> }>> {
  const payload = await rpc(900, "tools/list");
  expect(payload.error, JSON.stringify(payload.error)).toBeUndefined();
  return payload.result?.tools ?? [];
}

describe("the protected endpoint", () => {
  it("refuses a request with no token and points at the discovery document", async () => {
    const response = await rpcRequest(1, "tools/list", {}, "");
    expect(response.status).toBe(401);

    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain("resource_metadata=");
    expect(challenge).toContain("/.well-known/oauth-protected-resource");
  });

  it("refuses a token whose company is not one the user belongs to", async () => {
    const forged = await mintToken(owner.userId, crypto.randomUUID());
    const result = await callTool(2, "whoami", {}, forged);

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("no longer a member");
  });
});

describe("the caller's identity", () => {
  it("reports the user, the company from the token and the role from the database", async () => {
    const result = await callTool(3, "whoami", {});

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      userId: owner.userId,
      orgId: owner.orgId,
      role: "admin",
    });
  });

  it("re-reads the role on every call instead of trusting the token", async () => {
    await env.AUTH_DB.prepare(
      "UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?",
    )
      .bind(owner.userId, owner.orgId)
      .run();

    try {
      const result = await callTool(4, "whoami", {});
      expect(result.structuredContent).toMatchObject({ role: "member" });
    } finally {
      await env.AUTH_DB.prepare(
        "UPDATE member SET role = 'admin' WHERE userId = ? AND organizationId = ?",
      )
        .bind(owner.userId, owner.orgId)
        .run();
    }
  });
});

describe("admin-only tools", () => {
  it("a member can't call the admin tool but an admin can", async () => {
    const denied = await callTool(510, "list_company_members", {}, memberOfOwnerOrg.token);
    expect(denied.isError).toBe(true);
    expect(textOf(denied)).toContain("403");

    const allowed = await callTool(511, "list_company_members", {}, owner.token);
    expect(allowed.isError).toBeUndefined();

    const payload = allowed.structuredContent as {
      orgId: string;
      members: Array<{ userId: string; role: string }>;
    };
    expect(payload.orgId).toBe(owner.orgId);

    const roles = new Map(payload.members.map((member) => [member.userId, member.role]));
    expect(roles.get(owner.userId)).toBe("admin");
    expect(roles.get(memberOfOwnerOrg.userId)).toBe("member");
  });
});

describe("the published tool list", () => {
  it("publishes the three sales tools, whoami and the admin tool", async () => {
    const names = (await listTools()).map((tool) => tool.name).sort();

    expect(names).toEqual([
      "answer_business_question",
      "compare_designs",
      "describe_schema",
      "list_company_members",
      "whoami",
    ]);
    // The notes tools belong to steps 2 to 4; this server answers sales
    // questions instead.
    expect(names).not.toContain("list_notes");
  });

  it("marks the three sales tools read-only", async () => {
    const tools = await listTools();
    const byName = new Map(tools.map((tool) => [tool.name, tool]));

    for (const name of ["describe_schema", "answer_business_question", "compare_designs"]) {
      expect(byName.get(name)?.annotations).toMatchObject({ readOnlyHint: true });
    }
  });
});

describe.skipIf(!DB_READY)("the sales tools against Neon", () => {
  let orgA: string;
  let orgB: string;
  let tokenA: string;
  let tokenB: string;

  beforeAll(async () => {
    orgA = await createCompany(owner.userId);
    orgB = await createCompany(owner.userId);
    tokenA = await mintToken(owner.userId, orgA);
    tokenB = await mintToken(owner.userId, orgB);

    // A small, known company: two customers, two products, four order lines.
    // The numbers are chosen so every expectation below can be checked by hand.
    await pool.query(
      `INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES
         ($1, 'cust_acme', 'Acme', 'acme@test.dev', 'Karachi'),
         ($1, 'cust_beta', 'Beta', 'beta@test.dev', 'Lahore')`,
      [orgA],
    );
    await pool.query(
      `INSERT INTO sales.categories (org_id, category_id, name) VALUES ($1, 'cat_widgets', 'Widgets')`,
      [orgA],
    );
    await pool.query(
      `INSERT INTO sales.products (org_id, product_id, name, category_id, list_price) VALUES
         ($1, 'prod_widget', 'Widget', 'cat_widgets', 10.00),
         ($1, 'prod_gadget', 'Gadget', 'cat_widgets', 20.00)`,
      [orgA],
    );
    await pool.query(
      `INSERT INTO sales.orders (org_id, order_id, ordered_at, customer_id) VALUES
         ($1, 'o1', '2026-01-15', 'cust_acme'),
         ($1, 'o2', '2026-02-10', 'cust_acme'),
         ($1, 'o3', '2026-02-20', 'cust_beta')`,
      [orgA],
    );
    await pool.query(
      `INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES
         ($1, 'o1', 1, 'prod_widget', 2, 10.00),
         ($1, 'o1', 2, 'prod_gadget', 1, 20.00),
         ($1, 'o2', 1, 'prod_widget', 1, 12.00),
         ($1, 'o3', 1, 'prod_gadget', 2, 20.00)`,
      [orgA],
    );

    // The same four lines in the spreadsheet, plus the two anomalies:
    // one cell holding two products, and Acme recorded in two cities.
    await pool.query(
      `INSERT INTO staging.flat_sales
         (org_id, order_id, line_no, order_date, customer_name, customer_email,
          customer_city, product_name, category_name, unit_price, quantity, extra_products)
       VALUES
         ($1, 'o1', 1, '2026-01-15', 'Acme', 'acme@test.dev', 'Karachi', 'Widget', 'Widgets', 10.00, 2, 'Gadget, Cable'),
         ($1, 'o1', 2, '2026-01-15', 'Acme', 'acme@test.dev', 'Karachi', 'Gadget', 'Widgets', 20.00, 1, NULL),
         ($1, 'o2', 1, '2026-02-10', 'Acme', 'acme@test.dev', 'Lahore',  'Widget', 'Widgets', 12.00, 1, NULL),
         ($1, 'o3', 1, '2026-02-20', 'Beta', 'beta@test.dev', 'Lahore',  'Gadget', 'Widgets', 20.00, 2, NULL)`,
      [orgA],
    );
  }, 60_000);

  afterAll(async () => {
    for (const table of [
      "sales.order_items",
      "sales.orders",
      "sales.products",
      "sales.categories",
      "sales.customers",
      "staging.flat_sales",
    ]) {
      await pool.query(`DELETE FROM ${table} WHERE org_id = ANY($1)`, [[orgA, orgB]]);
    }

    for (const orgId of [orgA, orgB]) {
      await env.AUTH_DB.prepare("DELETE FROM member WHERE organizationId = ?").bind(orgId).run();
      await env.AUTH_DB.prepare("DELETE FROM organization WHERE id = ?").bind(orgId).run();
    }
  }, 60_000);

  it("describes the tables, columns and keys", async () => {
    const result = await callTool(100, "describe_schema", {}, tokenA);
    expect(result.isError).toBeUndefined();

    const payload = result.structuredContent as {
      tables: Array<{ schema: string; table: string; columns: unknown[]; keys: string[] }>;
      rowCounts: Array<{ table: string; rows: number }>;
    };

    const names = payload.tables.map((table) => `${table.schema}.${table.table}`);
    expect(names).toEqual([
      "sales.customers",
      "sales.categories",
      "sales.products",
      "sales.orders",
      "sales.order_items",
      "staging.flat_sales",
    ]);

    const orders = payload.tables.find((table) => table.table === "orders");
    expect(orders?.keys.join(" ")).toContain("PRIMARY KEY");
    expect(orders?.keys.join(" ")).toContain("FOREIGN KEY");

    expect(payload.rowCounts.find((row) => row.table === "sales.orders")?.rows).toBe(3);
  });

  it("answers a business question from the normalized tables", async () => {
    const monthly = await callTool(
      101,
      "answer_business_question",
      { question: "monthly_revenue" },
      tokenA,
    );
    expect(monthly.isError).toBeUndefined();

    const revenue = (monthly.structuredContent as { rows: Array<Record<string, number>> }).rows;
    // January: two lines of order o1. February: 12 + 40.
    expect(revenue).toEqual([
      { month: "2026-01", revenue: 40, orders: 1 },
      { month: "2026-02", revenue: 52, orders: 2 },
    ]);

    const top = await callTool(
      102,
      "answer_business_question",
      { question: "top_products" },
      tokenA,
    );
    const products = (top.structuredContent as { rows: Array<Record<string, unknown>> }).rows;
    expect(products[0]).toMatchObject({ product: "Gadget", units: 3, revenue: 60 });
    expect(products[1]).toMatchObject({ product: "Widget", units: 3, revenue: 32 });
  });

  it("shows one company's data only, even with the same order ids", async () => {
    const result = await callTool(
      103,
      "answer_business_question",
      { question: "monthly_revenue" },
      tokenB,
    );

    expect(result.isError).toBeUndefined();
    expect((result.structuredContent as { rows: unknown[] }).rows).toEqual([]);
    expect(textOf(result)).toContain("no sales data");
  });

  it("compares the flat sheet with the normalized design and names the anomalies", async () => {
    const result = await callTool(
      104,
      "compare_designs",
      { question: "monthly_revenue" },
      tokenA,
    );
    expect(result.isError).toBeUndefined();

    const payload = result.structuredContent as {
      differences: unknown[];
      anomalies: {
        multiValueCells: Array<{ order_id: string }>;
        customersWithSeveralCities: Array<{ customer: string; cities: string }>;
        productsWithSeveralPrices: Array<{ product: string; lowest: number; highest: number }>;
        flatRevenue: number;
        normalizedRevenue: number;
      };
    };

    // Same revenue both ways, because the price charged is kept on each line.
    expect(payload.anomalies.flatRevenue).toBe(92);
    expect(payload.anomalies.normalizedRevenue).toBe(92);
    expect(payload.differences).toEqual([]);

    expect(payload.anomalies.multiValueCells).toHaveLength(1);
    expect(payload.anomalies.customersWithSeveralCities[0]).toMatchObject({
      customer: "acme@test.dev",
      cities: "Karachi, Lahore",
    });
    expect(payload.anomalies.productsWithSeveralPrices[0]).toMatchObject({
      product: "Widget",
      lowest: 10,
      highest: 12,
    });
  });
});

describe.skipIf(DB_READY)("the sales tools without a database", () => {
  it("returns a clear error instead of crashing when Neon is not configured", async () => {
    const result = await callTool(
      105,
      "answer_business_question",
      { question: "monthly_revenue" },
      owner.token,
    );

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("sales database could not be read");
  });
});
