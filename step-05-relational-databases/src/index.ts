import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
// Imported rather than reached through the fetch handler: the handler is
// created once at module scope, so a per-request `env` argument never reaches
// the tools. This binding resolves to the current request's bindings.
import { env as workerEnv } from "cloudflare:workers";
import { z } from "zod";
import { createAuth, type Auth } from "./auth";
import {
  consentPage,
  errorPage,
  hostOf,
  scriptResponse,
  signInPage,
  signedQueryFrom,
} from "./pages";
import {
  answerQuestion,
  BUSINESS_QUESTIONS,
  COMPARABLE_NAMES,
  COMPARABLE_QUESTIONS,
  compareDesigns,
  describeSchema,
  formatRows,
  formatSchema,
  QUESTION_NAMES,
} from "./sales";
import { resolveTenant, toAuthInfo, withTenant } from "./tenant";

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

function money(value: number): string {
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** A database problem the model can report, without echoing a connection string. */
function databaseError(error: unknown): CallToolResult {
  console.error("Sales database error:", error);
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [
      {
        type: "text",
        text:
          "The sales database could not be read, so this question has no answer yet. " +
          "Ask the person who runs the server to check the Neon connection and that the migrations have run. " +
          `Details: ${message}`,
      },
    ],
  };
}

function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "0.5.0",
  });

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales schema",
      description:
        "Return the tables, columns and keys of the sales database, plus how many rows the signed-in company has in each. Use when the user asks how the data is organized, what tables exist, what a primary or foreign key is, or why the design is normalized. Read-only and takes no arguments.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        tables: z.array(
          z.object({
            schema: z.string().describe("The schema the table lives in: sales or staging."),
            table: z.string().describe("The table's name."),
            columns: z.array(
              z.object({
                name: z.string(),
                type: z.string().describe("The PostgreSQL data type."),
                nullable: z.boolean(),
              }),
            ),
            keys: z
              .array(z.string())
              .describe("Primary key, unique, foreign key and check constraints."),
          }),
        ),
        rowCounts: z.array(
          z.object({
            table: z.string().describe("The qualified table name."),
            rows: z.number().int().describe("Rows this company owns in that table."),
          }),
        ),
      }),
      annotations: READ_ONLY,
    },
    (_args, ctx): Promise<CallToolResult> =>
      withTenant(ctx, async (tenant) => {
        try {
          const schema = await describeSchema(tenant.orgId);
          return {
            content: [{ type: "text", text: formatSchema(schema) }],
            structuredContent: schema,
          };
        } catch (error) {
          return databaseError(error);
        }
      }),
  );

  const questionList = QUESTION_NAMES.map(
    (name) => `- ${name}: ${BUSINESS_QUESTIONS[name].description}`,
  ).join("\n");

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a business question",
      description:
        "Answer one of ten fixed sales questions for the signed-in company: revenue by month, top products, best customers, revenue by category, orders per month, average order value, revenue by city, units sold, repeat customers and largest orders. The SQL is written and scoped by the server; no query text is accepted. Use when the user asks a sales question that matches one of these. Questions:\n" +
        questionList,
      inputSchema: z.object({
        question: z
          .enum(QUESTION_NAMES)
          .describe(
            "Which fixed question to run. Pick the closest one to what the user asked; if none fits, say so rather than guessing.",
          ),
      }),
      outputSchema: z.object({
        question: z.string(),
        answer: z.string().describe("The answer as a small text table, ready to read out."),
        rows: z.array(
          z.record(z.string(), z.union([z.string(), z.number(), z.null()])),
        ),
      }),
      annotations: READ_ONLY,
    },
    ({ question }, ctx): Promise<CallToolResult> =>
      withTenant(ctx, async (tenant) => {
        try {
          const rows = await answerQuestion(tenant.orgId, question);
          const answer = formatRows(rows);

          return {
            content: [
              {
                type: "text",
                text:
                  rows.length === 0
                    ? `${BUSINESS_QUESTIONS[question].description}\n\nThis company has no sales data yet, so there is nothing to report.`
                    : `${BUSINESS_QUESTIONS[question].description}\n\n${answer}`,
              },
            ],
            structuredContent: { question, answer, rows },
          };
        } catch (error) {
          return databaseError(error);
        }
      }),
  );

  const comparableList = COMPARABLE_NAMES.map(
    (name) => `- ${name}: ${COMPARABLE_QUESTIONS[name].description}`,
  ).join("\n");

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the flat sheet with the normalized design",
      description:
        "Run the same question against the raw staging spreadsheet and the normalized sales tables, then report the differences and the anomalies the flat design causes: several products in one cell, one customer with two cities, one product with two prices. Use when the user asks why normalization matters, or why the old spreadsheet disagreed with itself. Questions:\n" +
        comparableList,
      inputSchema: z.object({
        question: z
          .enum(COMPARABLE_NAMES)
          .describe("Which question to run against both designs."),
      }),
      outputSchema: z.object({
        question: z.string(),
        answer: z.string().describe("A text summary of the comparison."),
        differences: z.array(
          z.object({
            key: z.string(),
            flat: z.number().nullable(),
            normalized: z.number().nullable(),
          }),
        ),
        anomalies: z.object({
          multiValueCells: z.array(
            z.object({ order_id: z.string(), cell: z.string() }),
          ),
          customersWithSeveralCities: z.array(
            z.object({ customer: z.string(), cities: z.string(), count: z.number().int() }),
          ),
          productsWithSeveralPrices: z.array(
            z.object({
              product: z.string(),
              prices: z.number().int(),
              lowest: z.number(),
              highest: z.number(),
            }),
          ),
          flatLines: z.number().int(),
          flatRevenue: z.number(),
          normalizedLines: z.number().int(),
          normalizedRevenue: z.number(),
        }),
      }),
      annotations: READ_ONLY,
    },
    ({ question }, ctx): Promise<CallToolResult> =>
      withTenant(ctx, async (tenant) => {
        try {
          const comparison = await compareDesigns(tenant.orgId, question);
          const { anomalies } = comparison;

          const lines = [
            `Flat spreadsheet: ${anomalies.flatLines} lines, ${money(anomalies.flatRevenue)} in revenue.`,
            `Normalized tables: ${anomalies.normalizedLines} lines, ${money(anomalies.normalizedRevenue)} in revenue.`,
            comparison.differences.length === 0
              ? "The two designs agree on every row of this answer."
              : "Where they disagree:",
          ];

          if (comparison.differences.length > 0) {
            lines.push(
              formatRows(
                comparison.differences.map((difference) => ({
                  [comparison.key]: difference.key,
                  flat: difference.flat,
                  normalized: difference.normalized,
                })),
              ),
            );
          }

          lines.push("", "What the flat sheet gets wrong:");
          if (anomalies.multiValueCells.length > 0) {
            lines.push(
              `- ${anomalies.multiValueCells.length} cell(s) hold several products, which violates 1NF: ` +
                anomalies.multiValueCells
                  .map((cell) => `${cell.order_id} = "${cell.cell}"`)
                  .join("; "),
            );
          }
          if (anomalies.customersWithSeveralCities.length > 0) {
            lines.push(
              `- A customer has more than one city: ` +
                anomalies.customersWithSeveralCities
                  .map((row) => `${row.customer} appears in ${row.cities}`)
                  .join("; "),
            );
          }
          if (anomalies.productsWithSeveralPrices.length > 0) {
            lines.push(
              `- A product has more than one price: ` +
                anomalies.productsWithSeveralPrices
                  .map(
                    (row) =>
                      `${row.product} ranges from ${money(row.lowest)} to ${money(row.highest)}`,
                  )
                  .join("; "),
            );
          }
          if (
            anomalies.multiValueCells.length === 0 &&
            anomalies.customersWithSeveralCities.length === 0 &&
            anomalies.productsWithSeveralPrices.length === 0
          ) {
            lines.push("- Nothing: this company's flat data is clean.");
          }

          lines.push(
            "",
            "The normalized tables store each of those facts once, so there is only one answer.",
          );

          const answer = lines.join("\n");

          return {
            content: [{ type: "text", text: answer }],
            structuredContent: {
              question,
              answer,
              differences: comparison.differences,
              anomalies,
            },
          };
        } catch (error) {
          return databaseError(error);
        }
      }),
  );

  server.registerTool(
    "whoami",
    {
      title: "Who am I",
      description:
        "Say which signed-in user and company this call is running as, and what role the user has there right now. Use when the user asks which account or company the assistant is working with. Takes no arguments.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        userId: z.string().describe("The signed-in user's id."),
        orgId: z.string().describe("The company (tenant) the user connected with."),
        role: z.string().describe("The user's current role in that company, read now."),
        scopes: z.array(z.string()).describe("The scopes the access token was granted."),
      }),
      annotations: READ_ONLY,
    },
    (_args, ctx): Promise<CallToolResult> =>
      withTenant(ctx, async (tenant) => ({
        content: [
          {
            type: "text",
            text: `Signed in as user ${tenant.userId} in company ${tenant.orgId}, with the role ${tenant.role}.`,
          },
        ],
        structuredContent: {
          userId: tenant.userId,
          orgId: tenant.orgId,
          role: tenant.role,
          scopes: [...tenant.scopes],
        },
      })),
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the members of the current company and their roles. Use when an admin asks who belongs to the company or what role someone has. Admins only: members receive a clear permission error.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        orgId: z.string().describe("The company whose members are listed."),
        members: z.array(
          z.object({
            userId: z.string().describe("The member's user id."),
            name: z.string().describe("The member's name."),
            email: z.string().describe("The member's email address."),
            role: z.string().describe("The member's role in this company."),
          }),
        ),
      }),
      annotations: READ_ONLY,
    },
    (_args, ctx): Promise<CallToolResult> =>
      withTenant(ctx, async (tenant) => {
        if (tenant.role !== "admin") {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text:
                  "Forbidden (403): only an admin can list company members. " +
                  `You are signed in as a ${tenant.role} in this company, so this action is not allowed.`,
              },
            ],
          };
        }

        const { results } = await workerEnv.AUTH_DB.prepare(
          `SELECT member.userId, member.role, user.name, user.email
           FROM member
           JOIN user ON user.id = member.userId
           WHERE member.organizationId = ?`,
        )
          .bind(tenant.orgId)
          .all<{ userId: string; role: string; name: string; email: string }>();

        const members = results.map((row) => ({
          userId: row.userId,
          name: row.name,
          email: row.email,
          role: row.role,
        }));

        return {
          content: [
            {
              type: "text",
              text:
                members.length === 0
                  ? "This company has no members."
                  : `${members.map((m) => `- ${m.name} <${m.email}> (${m.role}, id: ${m.userId})`).join("\n")}\n\n${members.length} member(s) in this company.`,
            },
          ],
          structuredContent: { orgId: tenant.orgId, members },
        };
      }),
  );

  return server;
}

const handler = createMcpHandler(createServer);

let auth: Auth | undefined;
function getAuth(env: Env): Auth {
  return (auth ??= createAuth({
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    database: env.AUTH_DB,
    findOrganizationId: async (userId) => {
      const ssoLinked = await env.AUTH_DB.prepare(
        `SELECT member.organizationId
         FROM member
         JOIN ssoProvider ON ssoProvider.organizationId = member.organizationId
         WHERE member.userId = ?
         ORDER BY member.createdAt DESC
         LIMIT 1`,
      )
        .bind(userId)
        .first<{ organizationId: string }>();
      if (ssoLinked) return ssoLinked.organizationId;

      const row = await env.AUTH_DB.prepare(
        "SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1",
      )
        .bind(userId)
        .first<{ organizationId: string }>();
      return row?.organizationId ?? null;
    },
  }));
}

const AUTH_ROUTE_PREFIXES = ["/api/auth", "/oauth2", "/.well-known"];

function isAuthRoute(pathname: string): boolean {
  return AUTH_ROUTE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

function mcpResource(env: Env): string {
  return `${new URL(env.BETTER_AUTH_URL).origin}/mcp`;
}

function bearerToken(request: Request): string {
  const header = request.headers.get("authorization") ?? "";
  return header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
}

let protectedHandler: ((request: Request) => Promise<Response>) | undefined;

function mcpHandler(env: Env): (request: Request) => Promise<Response> {
  return (protectedHandler ??= requireMcpAuth(
    getAuth(env),
    (request, claims) =>
      handler.fetch(request, { authInfo: toAuthInfo(bearerToken(request), claims) }),
    { resource: mcpResource(env) },
  ));
}

async function verifiedOAuthQuery(
  authInstance: Auth,
  url: URL,
): Promise<{ query: string; ok: boolean }> {
  const query = signedQueryFrom(url);
  if (!query) return { query, ok: true };

  const { secretConfig } = await authInstance.$context;
  const ok = await verifyOAuthQueryParams(query, secretConfig as unknown as string);
  return { query, ok };
}

async function consentResponse(
  authInstance: Auth,
  url: URL,
  headers: Headers,
): Promise<Response> {
  const { query, ok } = await verifiedOAuthQuery(authInstance, url);
  if (!query) {
    return errorPage("This approval request is incomplete. Start again from Claude or ChatGPT.");
  }
  if (!ok) {
    return errorPage("This approval link has expired or was changed. Start again from Claude or ChatGPT.");
  }

  const params = new URLSearchParams(query);
  const clientId = params.get("client_id") ?? "";
  let clientName = hostOf(clientId);
  try {
    const client = await authInstance.api.getOAuthClientPublic({
      query: { client_id: clientId },
      headers,
    });
    // Keep the host when the client has no name of its own.
    if (client.client_name) clientName = client.client_name;
  } catch {
    // Unknown or disabled client: keep showing the host, and let the consent
    // POST fail if the client really is unusable.
  }

  return consentPage({
    oauthQuery: query,
    clientId,
    clientName,
    redirectUri: params.get("redirect_uri") ?? "",
    scopes: (params.get("scope") ?? "").split(" ").filter(Boolean),
  });
}

export default {
  async fetch(request: Request, env: any, ctx: any): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === "/auth.js") return scriptResponse();

    if (pathname === "/sign-in") {
      const { query, ok } = await verifiedOAuthQuery(getAuth(env), url);
      return ok
        ? signInPage(query)
        : errorPage("This sign-in link has expired or was changed. Start again from Claude or ChatGPT.");
    }

    if (pathname === "/consent") {
      return consentResponse(getAuth(env), url, request.headers);
    }

    if (isAuthRoute(pathname)) {
      return getAuth(env).handler(request);
    }

    if (pathname === "/mcp") {
      if (request.method === "OPTIONS") {
        return handler(request, env, ctx);
      }

      const response = await mcpHandler(env)(request);
      // The 401 challenge comes from the auth gate (not the MCP handler), so it
      // may not carry CORS headers. Browser clients need them to read the
      // challenge and discover where to sign in.
      if (!response.headers.has("access-control-allow-origin")) {
        const headers = new Headers(response.headers);
        headers.set("access-control-allow-origin", "*");
        headers.set(
          "access-control-expose-headers",
          "WWW-Authenticate, MCP-Protocol-Version, Mcp-Session-Id",
        );
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      }
      return response;
    }

    // Anything else is not ours. The MCP handler answers 404 with the CORS
    // headers a browser client expects.
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
