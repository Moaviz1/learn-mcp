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
    resources?: Array<{
      uri: string;
      name: string;
      title?: string;
      description?: string;
      mimeType?: string;
    }>;
    resourceTemplates?: Array<{ uriTemplate: string; name: string; mimeType?: string }>;
    contents?: Array<{ uri: string; mimeType?: string; text?: string }>;
    prompts?: Array<{
      name: string;
      description?: string;
      arguments?: Array<{ name: string; required?: boolean }>;
    }>;
    messages?: Array<{ role: string; content: { type: string; text?: string } }>;
  };
  error?: { code: number; message: string; data?: unknown };
};

/**
 * Send one JSON-RPC request over the Worker's real `/mcp` endpoint and return
 * the whole envelope, error included, so a test can assert on either half.
 *
 * `Mcp-Name` mirrors `params.name` or `params.uri`, which the 2026-07-28 spec
 * requires on `tools/call`, `prompts/get` and `resources/read`.
 */
async function rpc(
  id: number,
  method: string,
  params: Record<string, unknown> = {},
): Promise<JsonRpcResponse> {
  const name = params.name ?? params.uri;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    // `exports.default.fetch` is not a real incoming request, so the Host
    // header the handler's origin check expects has to be set here.
    host: "localhost",
    "MCP-Protocol-Version": PROTOCOL_VERSION,
    "Mcp-Method": method,
  };

  if (typeof name === "string") {
    headers["Mcp-Name"] = name;
  }

  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...params,
        // The 2026-07-28 protocol carries the version and client identity with
        // every request, so there is no initialize handshake to do first.
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "0.0.1" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });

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
): Promise<ToolResult> {
  const payload = await rpc(id, "tools/call", { name, arguments: args });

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
  it("publishes the four notes tools and no overloaded one", async () => {
    const tools = await listTools();
    const names = tools.map((tool) => tool.name).sort();

    expect(names).toEqual(["create_note", "delete_note", "get_note", "list_notes"]);
    // Step 02 showed why one vague `notes` tool loses to four named ones, so
    // the server must never grow one back.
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

describe("the notes resources", () => {
  it("lists one note:// resource per note", async () => {
    const first = await callTool(10, "create_note", {
      title: "Ali at Karachi Foods",
      body: "Wants the price list on Friday.",
    });
    const second = await callTool(11, "create_note", {
      title: "Stock count",
      body: "Rice is short.",
    });

    const ids = [first, second].map(
      (result) => (result.structuredContent as { id: string }).id,
    );

    const payload = await rpc(12, "resources/list");
    expect(payload.error).toBeUndefined();

    const resources = payload.result?.resources ?? [];
    // Same set as the notes, not the same order: `resources/list` promises the
    // resources that exist, and the host decides what to show.
    expect(resources.map((resource) => resource.uri).sort()).toEqual(
      ids.map((id) => `note://${id}`).sort(),
    );

    const byUri = new Map(resources.map((resource) => [resource.uri, resource]));
    expect(byUri.get(`note://${ids[0]}`)).toMatchObject({
      title: "Ali at Karachi Foods",
      mimeType: "text/markdown",
    });
  });

  it("reads a note's own text back from its uri", async () => {
    const created = await callTool(13, "create_note", {
      title: "Ali at Karachi Foods",
      body: "Wants the price list on Friday.",
    });
    const id = (created.structuredContent as { id: string }).id;

    const payload = await rpc(14, "resources/read", { uri: `note://${id}` });
    expect(payload.error).toBeUndefined();

    const contents = payload.result?.contents ?? [];
    expect(contents).toHaveLength(1);
    expect(contents[0].uri).toBe(`note://${id}`);
    expect(contents[0].mimeType).toBe("text/markdown");
    expect(contents[0].text).toContain("# Ali at Karachi Foods");
    expect(contents[0].text).toContain("Wants the price list on Friday.");
  });

  it("answers an unknown uri with -32602 and never empty contents", async () => {
    const uri = "note://7d3f6b21-0c4a-4f8e-9b2d-1e5a7c9b3f60";

    const payload = await rpc(15, "resources/read", { uri });

    // An empty `contents` array would reach the host as a blank attachment, so
    // the spec makes this an invalid-parameter error instead.
    expect(payload.result).toBeUndefined();
    expect(payload.error?.code).toBe(-32602);
    // The data echoes the uri, which is how a client tells a missing resource
    // from any other invalid-parameter error.
    expect(payload.error?.data).toEqual({ uri });
  });

  it("publishes the note://{id} template", async () => {
    const payload = await rpc(16, "resources/templates/list");
    expect(payload.error).toBeUndefined();

    const templates = payload.result?.resourceTemplates ?? [];
    expect(templates.map((template) => template.uriTemplate)).toContain("note://{id}");
  });
});

describe("the summarize_notes prompt", () => {
  it("publishes one prompt with an optional tag argument", async () => {
    const payload = await rpc(20, "prompts/list");
    expect(payload.error).toBeUndefined();

    const prompts = payload.result?.prompts ?? [];
    expect(prompts.map((prompt) => prompt.name)).toEqual(["summarize_notes"]);

    const tag = (prompts[0].arguments ?? []).find((argument) => argument.name === "tag");
    expect(tag).toBeDefined();
    expect(tag?.required).toBe(false);
  });

  it("tells the model which tools to use when no tag is given", async () => {
    const payload = await rpc(21, "prompts/get", { name: "summarize_notes" });
    expect(payload.error).toBeUndefined();

    const text = (payload.result?.messages ?? [])
      .map((message) => message.content.text ?? "")
      .join("\n");

    // A prompt is messages, not code: it can only point the model at the tools
    // and resources that do the work.
    expect(text).toContain("list_notes");
    expect(text).toContain("get_note");
    expect(text).toContain("note://");
  });

  it("narrows to the tag and allows an honest empty answer", async () => {
    const payload = await rpc(22, "prompts/get", {
      name: "summarize_notes",
      arguments: { tag: "Karachi Foods" },
    });
    expect(payload.error).toBeUndefined();

    const text = (payload.result?.messages ?? [])
      .map((message) => message.content.text ?? "")
      .join("\n");

    expect(text).toContain("Karachi Foods");
    expect(text).toContain("Do not guess");
  });
});
