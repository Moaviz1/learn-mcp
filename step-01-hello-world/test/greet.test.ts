import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const PROTOCOL_VERSION = "2026-07-28";

type JsonRpcResponse = {
  jsonrpc: string;
  id: number;
  result?: {
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: { greeting?: string };
    isError?: boolean;
  };
  error?: { code: number; message: string };
};

function requestBody(id: number, name: string): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: {
      name: "greet",
      arguments: { name },
      // The 2026-07-28 protocol carries the version and client identity with
      // every request, so there is no initialize handshake to do first.
      _meta: {
        "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
        "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "0.0.1" },
        "io.modelcontextprotocol/clientCapabilities": {},
      },
    },
  });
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

async function callGreet(id: number, name: string): Promise<string> {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      // `exports.default.fetch` is not a real incoming request, so the Host
      // header the handler's origin check expects has to be set here.
      host: "localhost",
      "MCP-Protocol-Version": PROTOCOL_VERSION,
      "Mcp-Method": "tools/call",
      "Mcp-Name": "greet",
    },
    body: requestBody(id, name),
  });

  expect(response.ok, `HTTP ${response.status}: ${await response.clone().text()}`).toBe(true);

  const payload = await readJsonRpc(response);
  expect(payload.error, JSON.stringify(payload.error)).toBeUndefined();

  const greeting = payload.result?.structuredContent?.greeting;
  expect(greeting, "every response must carry a greeting").toBeTypeOf("string");

  return greeting as string;
}

describe("greet with a stateless handler", () => {
  it("returns each caller's own name across 20 concurrent requests", async () => {
    // Fixed-width names, so one name can never be a substring of another and a
    // mixed-up response cannot pass by accident.
    const names = Array.from(
      { length: 20 },
      (_, index) => `Person-${String(index + 1).padStart(2, "0")}`,
    );

    const greetings = await Promise.all(
      names.map((name, index) => callGreet(index + 1, name)),
    );

    greetings.forEach((greeting, index) => {
      expect(greeting).toBe(`Hello, ${names[index]}! Welcome to Stockroom.`);
    });

    // If one request's data leaked into another, two callers would share a
    // greeting and this set would be smaller than 20.
    expect(new Set(greetings).size).toBe(names.length);
  });
});
