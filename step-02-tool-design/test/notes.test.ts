import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";

const PROTOCOL_VERSION = "2026-07-28";

type JsonRpcResponse = {
  jsonrpc: string;
  id: number;
  result?: {
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
    tools?: Array<{ name: string; annotations?: Record<string, unknown> }>;
  };
  error?: { code: number; message: string };
};

function requestBody(
  id: number,
  name: string,
  args: Record<string, unknown>,
): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: {
      name,
      arguments: args,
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

type ToolResult = NonNullable<JsonRpcResponse["result"]>;

async function callTool(
  id: number,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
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
      "Mcp-Name": name,
    },
    body: requestBody(id, name, args),
  });

  expect(response.ok, `HTTP ${response.status}: ${await response.clone().text()}`).toBe(true);

  const payload = await readJsonRpc(response);
  expect(payload.error, JSON.stringify(payload.error)).toBeUndefined();
  expect(payload.result, "every tools/call must return a result").toBeDefined();

  return payload.result as ToolResult;
}

function textOf(result: ToolResult): string {
  return (result.content ?? []).map((block) => block.text ?? "").join("\n");
}

async function listTools(): Promise<Array<{ name: string; annotations?: Record<string, unknown> }>> {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      host: "localhost",
      "MCP-Protocol-Version": PROTOCOL_VERSION,
      "Mcp-Method": "tools/list",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 900,
      method: "tools/list",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "0.0.1" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });

  expect(response.ok).toBe(true);

  const payload = await readJsonRpc(response);
  expect(payload.error, JSON.stringify(payload.error)).toBeUndefined();

  return payload.result?.tools ?? [];
}

// Each test starts from an empty namespace, so no test depends on another's
// writes or on the order they run in.
beforeEach(async () => {
  const listed = await env.NOTES.list({ prefix: "note:" });
  await Promise.all(listed.keys.map((key) => env.NOTES.delete(key.name)));
});

describe("the notes toolset", () => {
  it("starts with no notes and says how to create the first one", async () => {
    const result = await callTool(1, "list_notes", {});

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ total: 0, showing: 0, notes: [] });
    expect(textOf(result)).toContain("create_note");
  });

  it("creates a note and reads the same text back by id", async () => {
    const created = await callTool(2, "create_note", {
      title: "Called Ali at Karachi Foods",
      body: "Wants a price list on Friday. Send the 2026 catalogue.",
    });

    const note = created.structuredContent as { id: string; title: string };
    expect(note.id).toMatch(/^[0-9a-f-]{36}$/);
    // The id must appear in the text too: that is what the model copies into
    // the next call.
    expect(textOf(created)).toContain(note.id);

    const fetched = await callTool(3, "get_note", { id: note.id });
    expect(fetched.structuredContent).toMatchObject({
      id: note.id,
      title: "Called Ali at Karachi Foods",
      body: "Wants a price list on Friday. Send the 2026 catalogue.",
    });
  });

  it("returns a recoverable error for an unknown id", async () => {
    const result = await callTool(4, "get_note", {
      id: "7d3f6b21-0c4a-4f8e-9b2d-1e5a7c9b3f60",
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("list_notes");
  });

  it("respects limit while still reporting the real total", async () => {
    for (const title of ["First", "Second", "Third"]) {
      await callTool(5, "create_note", { title, body: `${title} body` });
    }

    const result = await callTool(6, "list_notes", { limit: 2 });
    const listed = result.structuredContent as { total: number; showing: number };

    expect(listed.total).toBe(3);
    expect(listed.showing).toBe(2);
  });

  it("deletes a note, then reports it missing on the next read", async () => {
    const created = await callTool(7, "create_note", {
      title: "Temporary",
      body: "This one is going away.",
    });
    const id = (created.structuredContent as { id: string }).id;

    const deleted = await callTool(8, "delete_note", { id });
    expect(deleted.structuredContent).toEqual({ id, deleted: true });

    const afterDelete = await callTool(9, "get_note", { id });
    expect(afterDelete.isError).toBe(true);
  });

  it("keeps 20 concurrent writes apart", async () => {    // Fixed-width titles, so one title can never be a substring of another and
    // a mixed-up response cannot pass by accident.
    const titles = Array.from(
      { length: 20 },
      (_, index) => `Note-${String(index + 1).padStart(2, "0")}`,
    );

    const created = await Promise.all(
      titles.map((title, index) =>
        callTool(100 + index, "create_note", { title, body: `${title} body` }),
      ),
    );

    const ids = created.map((result) => (result.structuredContent as { id: string }).id);
    // If one request's data leaked into another, two callers would share an id
    // and this set would be smaller than 20.
    expect(new Set(ids).size).toBe(titles.length);

    const readBack = await Promise.all(
      ids.map((id, index) => callTool(200 + index, "get_note", { id })),
    );

    readBack.forEach((result, index) => {
      expect(result.structuredContent).toMatchObject({
        title: titles[index],
        body: `${titles[index]} body`,
      });
    });
  });
});

describe("the published tool list", () => {
  it("publishes the four good tools and never the deliberately bad one", async () => {
    const tools = await listTools();
    const names = tools.map((tool) => tool.name).sort();

    expect(names).toEqual(["create_note", "delete_note", "get_note", "list_notes"]);
    // `src/bad-notes-tool.ts` is a teaching artifact. If it is ever registered,
    // the model starts choosing it over the good tools and this test fails.
    expect(names).not.toContain("notes");
  });

  it("advertises the hints the hosts read", async () => {
    const tools = await listTools();
    const byName = new Map(tools.map((tool) => [tool.name, tool]));

    expect(byName.get("list_notes")?.annotations).toMatchObject({ readOnlyHint: true });
    expect(byName.get("get_note")?.annotations).toMatchObject({ readOnlyHint: true });
    expect(byName.get("delete_note")?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
    });
  });
});
