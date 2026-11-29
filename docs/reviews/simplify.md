# /simplify review

Range: `ce9ff17^..master` plus the working tree after the deslop pass. Scope: `src/`, `scripts/`, the tests that import moved helpers, and `README.md`.

Quality only. Bugs are covered in `docs/reviews/code-review.md`.

## Reuse: one helper instead of copies

| New helper | Replaces | Call sites |
|---|---|---|
| `toJson(value)` in `src/lib/json-config.ts` | 4 copies of `` `${JSON.stringify(v, null, 2)}\n` `` | `harness.ts`, `hook-install.ts`, `map.ts`, `inspect-cli.ts` |
| `readPrompt(...parts)` in `src/lib/package-root.ts` | `readFileSync(promptPath(...), "utf8")` in 4 files | `pointers.ts`, `hook-install.ts`, `opencode.ts`, `postsession.ts` |
| `isDirectory` / `isFile` in `src/lib/fs.ts` | `existsSync && statSync().isX()` pairs, and a bare `statSync` that threw `ENOENT` instead of the friendly message | `engine.ts`, `owned-files.ts`, `hook-install.ts`, `paths.ts` |
| `existingDirectory` moved to `src/memory/paths.ts`, default message | The same message copied at 2 call sites; `cli/main.ts` had to import `cli/init.ts` just to reach it | `main.ts`, `init.ts` |
| `SCOPE_CHOICES` / `ScopeChoice` in `src/memory/categories.ts` | `RecallScope`, `RuleScope`, `"both" \| Scope` written 6 times | CLI, MCP server, binder, search |
| `RECALL_HARNESSES`, `SETUP_HOSTS`, `RecallHarness`, `SetupHost`, `InstallScope` taken from `src/hosts/specs.ts` | Second copies in `commands.ts`, `init.ts`, `recall-hook.ts` | CLI and host installers |
| `INSTRUCTION_MARKERS` in `scripts/repo.mjs` | The marker pair written out in 2 scripts | `sync-prompts.mjs`, `validate-plugins.mjs` |
| `present(file, problem, problems)` in `validate-plugins.mjs` | 4 copies of "missing → push problem → continue" | same file |
| `totalTokens`, `newestThenId` in `src/memory/search.ts` | 3 token sums and 3 copies of the final tie-break | `search.ts`, `retrieval.ts` |
| `memoryProvenance` in `src/retrieval/retrieval.ts` | The project/updated line built twice | `memory_search` text and the recall hook |
| `renderPostsession` in `src/hosts/postsession.ts` | `fillTemplate(..., { instructions, project_binding })` at 2 call sites | `postsession.ts`, `opencode.ts` |

## Altitude: fewer layers

- **`scopedMap` in `src/mcp/server.ts` deleted.** It was a three-way `switch` around `engine.map(scope)`. A fourth `map(scope?)` overload lets the caller pass the scope straight through.
- **`Engine` re-exports cut.** `engine.ts` re-exported 13 names from `search.ts` and `db.ts`. Callers that need search helpers now import `search.ts` directly. The engine re-exports only what its own API needs (`EngineError`, `SearchHit`, `SearchInput`, `SearchResult`, `EngineErrorCode`).
- **`opencode.ts` no longer re-exports `opencodeRulesFile`.** Callers import it from `specs.ts`, where it lives.
- **`parseRecallHarness`, `parseRecallMode` and `parsePostsessionMode` moved into `commands.ts`.** Flag parsing belongs at the CLI boundary, so the host modules no longer carry CLI error messages.
- **`hookHosts` now checks `HOST_SPECS[id].memory.kind !== "hooks"`, not `includes("opencode")`.** This closes the last `id === "opencode"` style check outside `HOST_SPECS`.

## Rule A: a state model for `init`

`init` read `process.stdin.isTTY` and `--yes` in four places, through two helpers (`canAsk`, `canWriteGlobal`) that could drift apart. Now one value decides it:

```ts
type InitMode = "ask" | "yes" | "headless";
```

| Mode | When | Global files | Host menu | Hook wizard |
|---|---|---|---|---|
| `ask` | a terminal, no `--yes` | written | asked | runs |
| `yes` | `--yes` | written | all installed | skipped |
| `headless` | no terminal, no `--yes` | untouched | none | skipped |

The hidden TypeSafe key prompt still depends only on having a terminal. A comment says why.

## Efficiency

- **Lazy command modules (`src/cli/main.ts`).** Each command imports only what it uses. The recall hook runs on every prompt and the legacy `postsession` hook only prints `{}`. Neither now loads the MCP SDK, zod or the installers.
- **The MCP handshake no longer waits for the keychain.** `runMcp` starts `loadTypeSafeEvaluator()` without awaiting it, and only `memory_search` awaits it. On macOS a keychain read can block on a permission prompt. The loader never rejects (every failure becomes `apiKey: ""` plus a warning), so the pending promise cannot become an unhandled rejection.
- **Map files are rewritten only for the scope that changed.** Before, `create`, `edit`, `promote`, `demote` and `delete` rewrote both the global and the project `memory-map.md`/`.json`, which meant reading every category database twice per write.
- **Category hint check is memoized** in `mergeCandidates`. It returns early when no category hints are given (most searches). Otherwise it runs NFKC canonicalization once per category name, not once per row and sort comparison.

## README

- Folded "Requirements and install" and "Init and server" into "From a checkout" and "Server and environment". `INSTALL.md` already holds the install steps.
- Replaced the old "`--project` omitted means unbound" text with the phase 4b auto-bind rule.

## Looked at and kept

- **`--postsession on`**: a deprecated alias that still works. Removing it would break existing hook commands in users' configs.
- **The section dividers in `init.ts`** (see `deslop.md`).
- **`selectCandidates`' two modes (`small` / `large`)**: they already form a union, and merging them would hide the 60-row / 12,000-token switch.

## Result

No behavior change. `npm run check` passes (typecheck, test typecheck, type-aware lint, 426 tests in 33 files, prompt drift, plugin validation).
