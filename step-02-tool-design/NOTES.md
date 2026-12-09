# Step 02 — Notes

**Live server:** https://learn-mcp-step-02.moaviz-siddique.workers.dev/mcp

My working notes for the second step: the two demo tools are gone, and the server
now offers Stockroom's notes toolset (`list_notes`, `get_note`, `create_note`,
`delete_note`) with the notes stored in Workers KV instead of the Worker's memory.

## Run it locally

```powershell
cd step-02-tool-design
npm install
npm run dev
```

The endpoint is `http://127.0.0.1:8787/mcp`. As in step 01, `GET /mcp` in a browser
returns **405 Method not allowed**, because `/mcp` answers POST only: it is an API
endpoint, not a web page. To click through it, run `npx @modelcontextprotocol/inspector`,
set **Streamable HTTP** and the URL above, then open **Tools → List Tools**.

## Test it

```powershell
npm test            # 8 tests, Vitest in the Workers runtime
npm run typecheck   # wrangler types && tsc (src and test/)
```

`test/notes.test.ts` empties the `NOTES` namespace before each test, so no test
depends on another one's writes or on the order they run in. It covers:

- an empty list, and the hint that `create_note` adds the first note
- create, then read the same text back by id (the id must appear in the text too,
  because that is what the model copies into the next call)
- an unknown id returning `isError` with a pointer to `list_notes`
- `limit` respected while `total` still reports the real count
- delete, then a read that reports the note missing
- 20 concurrent `create_note` calls, all with different ids, each read back with its
  own body - the statelessness check carried over from step 01
- `tools/list` publishing exactly the four good tools and never the deliberately
  bad one, so a teaching artifact cannot leak into the deployed list

The same `tools/list` response is also asserted to carry `readOnlyHint: true` on both
read tools and `destructiveHint: true` on `delete_note` only, so the annotations cannot
silently regress.

## Create the KV namespace

Once per step, before the first deploy:

```powershell
npx wrangler kv namespace create learn-mcp-step-02-notes
```

It prints an id, which goes into `wrangler.jsonc` as the `NOTES` binding. Wrangler
offers its own binding name derived from the title; I overrode it, because the step
requires the binding to be exactly `NOTES`:

```jsonc
"kv_namespaces": [
  { "binding": "NOTES", "id": "55cf51109689407fa26def63d5deedae" }
]
```

`wrangler types` then regenerates `worker-configuration.d.ts` so TypeScript sees
`NOTES: KVNamespace` on `Env`. Creating the namespace is a one-off; each later step
gets its own, so an earlier step's notes are never touched by a later one.

## Deploy it

```powershell
npm run deploy
```

```text
https://learn-mcp-step-02.moaviz-siddique.workers.dev/mcp
Worker name:  learn-mcp-step-02
Server info:  learn-mcp-step-02 v0.2.0
Version ID:   17731d0d-20ec-4d34-8db1-2743f1e36371
KV binding:   env.NOTES (55cf51109689407fa26def63d5deedae)
```

`compatibility_date` is `2026-12-08`. My local date was already 2026-12-09 when I
created the step, but UTC was still on the 8th, and Wrangler rejects a compatibility
date that is ahead of UTC. The rule is: use today's date **in UTC**, not on the clock
in front of you.

There is still **no auth** (that arrives in step 4), so anyone with this URL can read,
create and delete Stockroom's notes.

## The four tools

| Tool | Input | Annotations | Fails how |
| --- | --- | --- | --- |
| `list_notes` | `limit` int 1-50 (default 20), `order` enum `newest`\|`oldest` | read-only, idempotent | never |
| `get_note` | `id` as a UUID | read-only, idempotent | unknown id returns `isError` naming `list_notes` |
| `create_note` | `title` 1-120, `body` 1-2000, both trimmed | write, **not** idempotent | Zod rejects empty or oversized input |
| `delete_note` | `id` as a UUID | **destructive**, idempotent | unknown id returns `isError` naming `list_notes` |

Design choices worth remembering:

- The note **id is never supplied by the model**. `create_note` generates it with
  `crypto.randomUUID()` and returns it in the text as well as the structured output, so
  the model copies rather than invents. `get_note` and `delete_note` then demand the
  exact UUID shape, so a hallucinated id fails at the schema with a readable message.
- Reads and writes are **separate tools**, not one `manage_note` with an `action` enum.
  That keeps `destructiveHint` meaningful: a host can auto-approve `list_notes` and
  prompt only for `delete_note`.
- Each description says what the tool **does not** do, which is what stops the model
  picking the neighbour: `list_notes` returns titles only, `get_note` does not search by
  title, `delete_note` does not delete by title.

## Why the notes cannot live in the Worker's memory

A module-level `Map` would look fine in local development and break the moment the
server is live, for four separate reasons:

1. **Many copies run at once.** Cloudflare runs the Worker in isolates in many
   locations. A note written in one isolate is invisible to the next request that lands
   in another.
2. **Isolates are recycled.** They are discarded after idle periods, on deploys, and
   under memory pressure, and a restart means an empty map.
3. **Concurrent requests can be served by different isolates,** so a create and a list
   can race and the list wins.
4. **The handler is created once at module scope, the server per request.** A map inside
   `createServer()` dies with the request; a map outside it is shared by every concurrent
   request in the same isolate.

KV fixes all four because it is a service, not a variable. Its trade is the opposite
one: a write can take up to 60 seconds to appear in another region. That is fine for
notes and would not be for a balance, which is why business data moves to Postgres in
step 5.

## How the tools reach KV (the part that caught me out)

`createMcpHandler` calls the factory with a request context, and the factory signature
is:

```ts
(ctx: McpRequestContext) => McpServer   // ctx = { era, authInfo?, requestInfo? }
```

There is **no `env` in it**, so the `env` argument of `fetch(request, env, ctx)` cannot
reach the tools while the handler stays at module scope. The way through is Cloudflare's
module binding:

```ts
import { env as workerEnv } from "cloudflare:workers";
```

It resolves to the current request's bindings without rebuilding the handler per
request. I aliased it to `workerEnv` because the `env` parameter of `fetch` would
otherwise shadow it.

## Bad tool vs good tools

`src/bad-notes-tool.ts` holds one deliberately awful tool named `notes`: no description,
every field optional, one tool doing four jobs through a free-form `action` string, no
annotations, no output schema, and errors thrown instead of returned.
`TOOL-DESIGN-COMPARISON.md` explains what each fault costs.

It is **never registered** in `src/index.ts`. A test asserts that `tools/list` returns
only the four good tools, so registering it by accident fails the suite before it can
reach a client and start competing for the model's choice.

## Connected clients

- **Claude** (tested) - Customize → Connectors → **+ Add** → Add custom connector,
  URL above, sign-in method **No sign-in**, then enable it per chat via **+** →
  Connectors. The step 01 connector was switched off while testing, so the model saw
  only the four notes tools.
- **ChatGPT** (tested) - Plugins (`chatgpt.com/plugins`) → **+** → Add custom MCP
  server, same URL, authentication **No authentication**, **Create as a plugin**,
  then select it per message with **@**.

Test prompt, worded as a user would speak it and naming no tool:

```text
Show me the note about Karachi Foods.
```

Both clients routed it correctly. Claude searched the tools for "notes", called
`list_notes`, compared the titles, then called `get_note` with the full UUID it found.
ChatGPT showed the `Stockroom Step 02` plugin, ran the same lookup, and rendered the
result as a card built from the structured content.

`Temporary stock count` was deleted through `delete_note` against production KV, which
proves the destructive path end to end. `create_note` was also run in both clients, and
because the title was typed the same way both times the namespace now holds two notes
called "Ali called again". That duplication is the reason `create_note` is marked
`idempotentHint: false`: a host that retried it automatically would silently create
notes the user never asked for.

## Things I had to learn the hard way

- The `compatibility_date` must be today **in UTC**. A local date ahead of UTC is
  rejected, which bites in the hours after local midnight.
- `createMcpHandler`'s factory has no `env`; bindings come from
  `import { env } from "cloudflare:workers"`.
- `KV.list()` returns keys, not values, and in lexicographic key order. Sorting notes by
  creation time is done in code, and each note is fetched individually afterwards. That
  is fine for a notes demo and is replaced by SQL in step 5.
- Annotations change host behaviour, not tool selection. The model picks tools from
  names and descriptions; `annotations` are metadata for the client app afterwards.
- Annotations are also not a security control, because a server can claim anything. The
  real confirmation step, enforced by the server, arrives in step 16.

## Reflection

- **What I learned:** That a tool's name and description are the whole interface, because
  the model never sees the handler. Splitting the notes into four tools with explicit
  "does not" clauses made the routing predictable, while one `notes` tool with an
  `action` string would have forced the model to guess a word I never defined.
- **What was hard, and how I got past it:** Getting KV into a stateless handler. The
  factory takes a request context with no `env`, so the obvious `env.NOTES` failed, and
  building the handler inside `fetch` would have thrown away the statelessness from step
  01. I got past it by reading the installed type definitions, finding that the factory
  receives only `era`, `authInfo` and `requestInfo`, and using the `cloudflare:workers`
  binding instead.
- **What I will learn next on my own:** How resources and prompts differ from tools, and
  what it takes to make one shared skill plus per-company skills serve the right company
  every time.
