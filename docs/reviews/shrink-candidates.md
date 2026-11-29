# Shrink candidates (improve plan 5)

Measured on `master` after improve plans 1–4. `src/` is 5,163 lines (baseline 5,717). No code change in this note.

| # | Candidate | Where | Measured saving | Behavior risk | Verdict |
|---|---|---|---|---|---|
| 1 | Fold `prepareSearch`, `prepareSearchDebug` and `search` into one `search(input, purpose: "jev" \| "local"): SearchDebugSnapshot` | `src/memory/engine.ts` 270–282, callers in `retrieval.ts` and `inspect.ts` | ~8 lines in `engine.ts`, ~0 in callers (each adds `.result`). Net about −8. | Low: three thin wrappers over `runSearch`. About 25 test call sites change spelling. | Worth doing only alongside other engine work; the saving is small. |
| 2 | Type `SearchInput` from the zod schema in `server.ts` (`z.infer`) | `src/memory/search.ts` 52–91 (40 lines of interfaces), `src/mcp/server.ts` search `inputSchema` | Up to −40 in `search.ts`, +5 for exports. Net about −35. | Medium: `memory/` would import zod and the MCP-only `.describe()` text; the CLI `recall` and `inspect` paths would depend on the MCP layer's schema. `normalizeSearch` still has to validate (CLI input does not pass through zod). | Not recommended. It inverts the layer order (engine depends on server) for a one-off saving. |
| 3 | Merge the `small` and `large` result builders in `selectCandidates` | `src/memory/search.ts` 264–308 | 0. Both modes already go through one `snapshot()` closure; there is no duplicated field list left. | n/a | Already done; drop it. |

## Where the next real cut is

None of the three gets close to the "about half" goal. The remaining size is spread out, so the next round needs a different lever:

- **Delete, don't compress.** Check `src/cli/inspect-cli.ts` and `src/retrieval/inspect.ts` (debug paths) for use; a debug command nobody runs is the largest single removable unit.
- **Legacy migration** (`src/memory/migrate.ts`): once every user is past the `"2"` done-marker, the v1 reader can go. Needs a release note and a version floor, not a refactor.

Both are product decisions, so they are listed here rather than planned.
