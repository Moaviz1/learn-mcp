import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

/**
 * Build a fresh MCP server for one request.
 *
 * The stateless handler calls this factory on every request, so nothing that
 * belongs to a request may live outside it. Tools are registered here, on the
 * server instance that answers that request only.
 */
function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "0.1.0",
  });

  // Greet: the simplest possible tool. The description tells the model when to
  // reach for it; the schema is the only thing that validates the input.
  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Return a friendly greeting for one person. Use when the user says hello, asks for a greeting, or wants a short welcome message for someone by name.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1, "A name is required")
          .max(80, "Keep the name under 80 characters")
          .describe("The person's name, for example 'Ayesha' or 'Mr Khan'."),
      }),
      outputSchema: z.object({
        greeting: z.string().describe("The greeting, ready to show to the user."),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  // Get time: an optional argument with a safe default. An invalid time zone is
  // a user mistake we can explain, so we return it as a tool error the model
  // can recover from, not as an exception that ends the call.
  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time in a specific time zone. Use when the user asks what time or date it is, optionally for a city or region. Defaults to UTC.",
      inputSchema: z.object({
        timezone: z
          .string()
          .min(1)
          .max(64)
          .optional()
          .describe(
            "IANA time zone name, such as 'Asia/Karachi' or 'America/New_York'. Omit for UTC.",
          ),
      }),
      outputSchema: z.object({
        iso: z.string().describe("The current time in ISO 8601 format."),
        timezone: z.string().describe("The time zone the time was formatted in."),
        formatted: z.string().describe("A human-readable date and time."),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ timezone }) => {
      const tz = timezone ?? "UTC";
      const now = new Date();

      let formatted: string;
      try {
        formatted = new Intl.DateTimeFormat("en-US", {
          dateStyle: "full",
          timeStyle: "long",
          timeZone: tz,
        }).format(now);
      } catch {
        return {
          content: [
            {
              type: "text" as const,
              text: `"${tz}" is not a time zone I recognise. Use an IANA name such as "Asia/Karachi", "Europe/London" or "UTC".`,
            },
          ],
          isError: true,
        };
      }

      return {
        content: [{ type: "text", text: `${formatted} (${tz})` }],
        structuredContent: { iso: now.toISOString(), timezone: tz, formatted },
      };
    },
  );

  return server;
}

// Created once, at module scope: the handler is stateless, so it holds no
// request data and every instance of the Worker can answer any request.
const handler = createMcpHandler(createServer);

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // The handler owns /mcp (its default route) and rejects other paths itself.
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
