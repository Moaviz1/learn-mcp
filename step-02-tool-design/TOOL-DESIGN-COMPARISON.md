# Bad tool vs good tools

`src/bad-notes-tool.ts` holds one deliberately awful tool, `notes`. It is never
registered — it exists only so the contrast can be read side by side with the
four tools in `src/index.ts`.

## The two designs

**Bad** — one tool, four jobs, no description:

```ts
server.registerTool("notes", {
  inputSchema: z.object({
    action: z.string().optional(),
    query: z.string().optional(),
    data: z.any().optional(),
  }),
}, handler)
```

**Good** — four tools, each with one job:

```ts
server.registerTool("list_notes", {
  title: "List notes",
  description: "List saved notes, newest first, ... Does not return note bodies - use get_note ...",
  inputSchema: z.object({
    limit: z.number().int().min(1).max(50).default(20),
    order: z.enum(["newest", "oldest"]).default("newest"),
  }),
  outputSchema: ...,
  annotations: { readOnlyHint: true, destructiveHint: false, ... },
}, handler)
```

## Why the good version gets called correctly more often

**1. The model chooses from names and descriptions, so a vague name loses.**
The model never sees your code, your `switch`, or your intent. It sees one line
of text per tool. `notes` says nothing about what it does, so it is a candidate
for *every* notes request: listing, reading, creating, deleting. Four tools that
each say what they do give it four distinct targets instead of one blurry one.
This matters even more in clients that load tools on demand and match the user's
words against tool names: `list_notes` contains "notes" *and* the verb the user
used, while `notes` matches everything and therefore discriminates nothing.

**2. One job per tool means the model has no internal choice to get wrong.**
With `notes`, choosing the tool is only half the decision; the model must also
invent a value for `action`, and it has no vocabulary to pick from. It will try
`"create"`, `"add"`, `"save"`, `"new"` — the schema accepts all of them and the
handler silently does the default. With `create_note`, the tool *is* the action.
The ambiguous decision disappears rather than being re-encoded as a string.

**3. The schema is the guardrail, and a loose one catches nothing.**
`z.string().optional()` accepts `""`, a 40,000-character essay, or the wrong
thing entirely. The bad tool's `query` is used as a key *and* as an id, so the
model has to guess a convention that was never written down. The good schemas
reject a malformed id at the boundary with a readable message, before anything
touches storage, and Zod runs whether or not the host validated first.

**4. Required fields make missing arguments impossible instead of fatal.**
Every bad field is optional, so `notes` succeeds with `{}` and quietly lists
everything. `create_note` requires `title` and `body`; a call without them fails
fast and visibly, which is the behaviour you want in front of a customer.

**5. Structured output survives the trip back.**
The bad tool returns `JSON.stringify(...)` as prose. The model must parse text
to find an id, and can mis-read it. The good tools return `structuredContent`
against an `outputSchema`, so the shape is checked by the server and read
directly by the client, with a short text summary for hosts that don't read the
typed field yet.

**6. Annotations decide how the host treats the call.**
With none set, a client must assume the worst: a write, possibly destructive, to
the outside world. Every call prompts — and a genuine delete gets no louder
warning than a harmless read. The good set says `readOnlyHint: true` on the two
reads and `destructiveHint: true` on `delete_note` only, so the host can be
quiet when it should be and loud when it matters.

**7. Errors that name the next step keep the conversation alive.**
The bad tool throws. The model sees a failed call with no explanation and tends
to retry the same thing. The good tools return `isError: true` with a sentence
naming the tool that fixes it: *"No note with id … Use list_notes to see which
notes exist."*

## The prediction to test

The five prompts in the next step are all worded as a user would speak them,
naming no tool. The claim above is falsifiable: with the good set, the model
should pick the same tool you would pick, every time. If a prompt routes to the
wrong tool, the fix is in the name or the first words of the description — not
in the handler.

That is what "descriptions are prompts, and schemas are guardrails" means in
practice, and it is why the next four steps build on this one rather than
replacing it.
