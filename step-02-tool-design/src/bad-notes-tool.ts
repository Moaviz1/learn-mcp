import type { McpServer } from "@modelcontextprotocol/server";
import { env as workerEnv } from "cloudflare:workers";
import { z } from "zod";

/**
 * A deliberately bad tool, kept beside the good one so the two can be compared.
 *
 * It is NOT registered in `src/index.ts` and must never be: registering it
 * would put a vague, unguarded, destructive tool in the same list Claude and
 * ChatGPT see, and the model would sometimes choose it over the four good
 * tools. It exists to be read, not deployed.
 *
 * Everything wrong with it is deliberate. Each fault is numbered, and
 * TOOL-DESIGN-COMPARISON.md explains what each one costs.
 */

/** 1. The schema is a suggestion, not a guardrail: every field is optional and unconstrained. */
export const badNotesInputSchema = z.object({
  action: z.string().optional(),
  query: z.string().optional(),
  data: z.any().optional(),
});

export function registerBadNotesTool(server: McpServer): void {
  server.registerTool(
    // 2. A vague name. "notes" does not say whether it lists, reads, creates
    //    or deletes, so it competes with all four good tools and wins at random.
    "notes",
    {
      // 3. No description at all. The model has nothing to decide from except
      //    the word "notes" and three optional strings.
      inputSchema: badNotesInputSchema,
      // 4. No outputSchema, so nothing checks what comes back.
      // 5. No annotations, so every host has to assume the worst: a dangerous
      //    write to the outside world, on every call.
    },
    async ({ action, query, data }) => {
      // 6. One tool does four unrelated jobs, chosen by a free-form string that
      //    the model has to invent. Nothing stops "remove", "delete_all" or
      //    "DELETE" from arriving, and nothing confirms before acting.
      switch (action) {
        case "get": {
          const note = await workerEnv.NOTES.get(`note:${query}`, "json");
          // 7. Unstructured output: a raw object dumped as text, so the model
          //    has to re-parse it and may invent fields that were never there.
          return { content: [{ type: "text", text: JSON.stringify(note) }] };
        }

        case "create": {
          // 8. The client supplies the id and the key prefix, so it can
          //    overwrite any note, or write outside the notes namespace.
          await workerEnv.NOTES.put(`note:${query}`, JSON.stringify(data));
          // 9. A bare "ok": no id, so the model cannot refer to what it made.
          return { content: [{ type: "text", text: "ok" }] };
        }

        case "delete": {
          await workerEnv.NOTES.delete(`note:${query}`);
          return { content: [{ type: "text", text: "ok" }] };
        }

        default: {
          // 10. Returns every key in the namespace, unfiltered and uncapped,
          //     and throws on anything unexpected instead of returning a
          //     recoverable error the model could act on.
          const all = await workerEnv.NOTES.list();
          return { content: [{ type: "text", text: JSON.stringify(all) }] };
        }
      }
    },
  );
}
