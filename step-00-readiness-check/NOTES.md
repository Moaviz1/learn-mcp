# Step 00: Readiness Check — Notes

The reflection lines below are written in my own words. Review, commit, tag `step-00-done` and push in GitHub Desktop.

## Tool versions

| Tool | Version | Meets the bootcamp requirement? |
| --- | --- | --- |
| `node` | v24.22.3 | Yes — 24.22.1 or later |
| `npm` | 11.6.1 | Yes |
| `git` | 2.34.1.windows.1 | Yes |
| `npx wrangler` | 4.171.1 | Yes |

Checked after upgrading Node 24.19.0 → 24.22.3, with `node --version` confirming v24.22.3.

## The seven checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Yes | None |
| 2. The terminal | Yes | None |
| 3. Reading TypeScript | Yes | None |
| 4. HTTP, JSON and APIs | Yes | None |
| 5. SQL basics | Yes | None |
| 6. Keeping secrets safe | Yes | None |
| 7. Working with Claude in a Claude project | Yes | None |

## Reflection

- **What I learned:** "Node 24" is not enough on its own. The bootcamp needs the current Node 24 LTS, 24.22.1 or later, because the MCP Inspector won't start on older 24.x builds. I also learned how this repo is laid out: `AGENTS.md` holds the rules, `CLAUDE.md` just imports it, each step folder has only a README, and the code in every step is mine to write rather than something to download.
- **What was hard, and how I got past it:** The Node upgrade. My first attempt stopped at the administrator prompt with exit code 1602, because the command ran non-interactively and could not show the UAC prompt. Rerunning it so the prompt could appear let me approve elevation, and `node --version` then printed v24.22.3. The lesson I took: read the exit code instead of assuming the install failed for a mysterious reason.
- **What I will learn next on my own:** How a remote MCP server handles a request end to end: Streamable HTTP at `/mcp`, tools written with `createMcpHandler` and Zod schemas, and deploying the Worker with Wrangler in Step 01.
