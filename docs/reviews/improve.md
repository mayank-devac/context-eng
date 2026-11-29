# /improve: what is left after the overhaul

Written against `f306880` (`master`). Read-only survey, `quick` depth: hotspots only (memory engine, recall hook, `init`, pointer writer, host config parsers). Not audited: `scripts/`, `plugins/`, `system_prompts/` wording, the vendored skills.

Verification for every plan: `npm run check` must pass (typecheck, test typecheck, type-aware lint, vitest, prompt drift, plugin validation). While working, run one test file: `npx vitest run <file>`. Never run `npx context-eng` inside this repo: it starts the local package and once fork-bombed the machine. Use `node dist/cli-entry.js` after `npm run build`.

## Findings

| # | Finding | Category | Impact | Effort | Risk | Confidence |
|---|---|---|---|---|---|---|
| 1 | Automatic recall creates a project database for every folder you prompt in | correctness | M | S | low | high (reproduced) |
| 2 | `init --recall` stops at the first host that fails; later hosts are never set up | correctness / Rule A | M | M | low | high |
| 3 | A CRLF Cursor rule gets a second frontmatter block on first rewrite | correctness | L | S | low | medium |
| 4 | Codex TOML is read with line regexes in two places | tech debt | M | M | medium | high |
| 5 | `src/` is 5,091 lines, 11% below the 5,717 baseline, far from the "about half" goal | tech debt | M | L | medium | high |

Considered and rejected (already settled in `docs/decisions.md` or `docs/invariants.md`):
- **Id-based tools refuse when no project is bound**: invariant 5.
- **Instruction files use plain writes**: `CLAUDE.md` pitfall; atomic writes would create them as `0600`.
- **The pending evaluator promise**: fixed in `f306880`.

Dependency order: 1, 2 and 3 are independent. Land 4 before 5, because 5 may touch `harness.ts` and `doctor.ts`.

---

## Plan 1: recall must not create project storage

**Why.** The recall hook runs on every prompt. It opens `new Engine({ projectPath, refreshMaps: false })`. The engine's constructor opens the project store, which creates `~/.context/projects/<key>/catalog.db`. Reproduced on `f306880`:

```bash
H=$(mktemp -d); P=$(mktemp -d)
echo "{\"hook_event_name\":\"UserPromptSubmit\",\"cwd\":\"$P\",\"prompt\":\"how do we deploy this\"}" \
  | CONTEXT_ENG_HOME=$H TYPESAFE_API_KEY= node dist/cli-entry.js hook --harness claude --mode automatic --local
find $H -type f    # lists global/catalog.db AND projects/p-…/catalog.db
```

With automatic recall, `~/Downloads` or `/tmp/x` each get a project folder. The doc comment on `recallMemories` says it opens storage "read-only".

**Current code** (`src/hosts/recall-hook.ts`, `recallMemories`):

```ts
if (!isDirectory(projectPath)) throw new Error("hook project is not a directory");
const engine = new Engine({ projectPath, refreshMaps: false, ...(options.home === undefined ? {} : { home: options.home }) });
…
const { result } = await retrieveMemories(engine, { query, limit: 5 }, evaluator);
const { projectPath: bound } = engine.layout;
```

**Steps.**
1. In `recallMemories`, compute `layoutFor(resolveProjectPath(projectPath), home)` (`src/memory/paths.ts`; `home` is `options.home ?? contextHome()`). If `existsSync(layout.projectCatalogDb)` is false, open `new Engine({ refreshMaps: false, home })` with **no** `projectPath`. Search with `filters: { scope: "global" }` and render hits with `projectPath: undefined`.
2. Keep the current path when the catalog exists.
3. Do not add an engine option. The engine stays "projectPath present = bound" (see `docs/decisions.md`, Memory).

**Test.** In `test/hosts/recall-hook.test.ts`, add `it("does not create project storage for a folder with no memories", …)`, following the existing `"uses the event project…"` test. Run the hook on a fresh temp project and assert `projects/` does not exist under the temp `CONTEXT_ENG_HOME`, and that a global memory is still returned.

**Done when.** The test passes, the reproduction above lists only `global/catalog.db`, and `npm run check` passes.

**Stop and report if** a project with a legacy single-file database (`layout.projectDb`) but no catalog must still be migrated on recall. In that case, check `layout.projectDb` too.

---

## Plan 2: per-host outcomes for `init --recall` / `--postsession`

**Why.** `runInitHooks` (`src/cli/init.ts`) loops over hosts. `installRecallHooks` throws on a conflict, for example `"Recall is already installed in …"` or `"A different recall skill owns …"`. The throw ends the loop: earlier hosts are changed, later ones are skipped, and the user sees one error. `init` for MCP servers already handles this right. `installHosts` in `src/hosts/harness.ts` returns a `HostOutcome` union (`not_installed | not_selected | failed | kept | unchanged | written`) and formats it exhaustively. Match that pattern (Rule A in `CLAUDE.md`).

**Steps.**
1. Define `type HookOutcome = { id: SetupHost } & ({ status: "changed"; files: string[] } | { status: "unchanged" } | { status: "failed"; error: string })`.
2. Wrap each host's install in `try`/`catch`, collect the outcomes, and print them with a `switch` that ends in `assertNever` (`src/lib/errors.ts`).
3. After printing, set `process.exitCode = 1` if any host failed. Do not throw: the other hosts' changes are already on disk, and each host's own install already rolls back its own files.

**Test.** In `test/cli/main.test.ts`, give Claude a user-owned recall skill and Codex nothing. Run `init --recall manual --claude-only --codex-only`. Assert that Codex files are written, that the Claude error is printed, and that the exit code is 1.

**Out of scope.** `installRecallHooks` itself and the hook wizard prompts.

---

## Plan 3: CRLF frontmatter in Cursor rules

**Why.** `src/cli/pointers.ts` uses `const FRONTMATTER = /^---\n[\s\S]*?\n---\n/;`. A `.mdc` file saved with CRLF does not match it, so `withFrontmatter` puts our frontmatter on top and keeps the user's below as body text. Cursor then reads `alwaysApply` from ours, and the user's settings are shown as text.

**Steps.** Change the regex to `/^---\r?\n[\s\S]*?\r?\n---\r?\n/`. Leave line endings in the rest of the file as they are.

**Test.** In `test/cli/main.test.ts`, next to "keeps a Cursor rule byte-identical when rewritten with the same block", add a CRLF case: one frontmatter block after the write, and the user's `globs:` line kept.

---

## Plan 4: one Codex TOML reader

**Why.** Codex's `[mcp_servers.context-eng]` table is located by `CODEX_HEADER` / `codexSection` (`src/hosts/harness.ts`). `codexServer` in `src/hosts/doctor.ts` then pulls `command` and `args` out with regexes plus `JSON.parse`. That parse broke on a TOML-only escape (fixed in `f306880` by falling back to "check it by hand"). Multi-line arrays, literal strings (`'…'`) and inline tables are still not read.

**Steps.**
1. Evaluate `smol-toml` (MIT, no dependencies) for **parsing only**. Keep `upsertCodexServer`'s line-based write, because it keeps the user's comments and formatting, which a parse-and-serialize would drop (invariant 10).
2. Add `codexServer(text): { command: string; args: string[] } | undefined` in `harness.ts`, built on the parser. Use it in `codexPlan` and in doctor.
3. Delete the regex parsing in doctor.

**Stop and report if** adding a runtime dependency is not wanted. Then keep the regexes and only add tests for multi-line `args`.

**Test.** Extend `test/hosts/doctor.test.ts` and `test/hosts/harness.test.ts` with multi-line `args`, a literal-string `command` and a `\U` escape.

---

## Plan 5: the next round of shrinking (investigation first)

**Why.** The brief asked for about half of `src/`; the overhaul reached −11% (see `docs/summary.md`). Most of the cut code was spread out, and three files now hold 27% of `src/`:

- `memory/engine.ts`: 518 lines
- `memory/search.ts`: 475 lines
- `mcp/server.ts`: 365 lines

**Candidates to measure, not to apply blindly:**
- `Engine.prepareSearch`, `prepareSearchDebug` and `search` are three entry points over one `runSearch(input, forJev)`. Check whether the debug snapshot can be the only return.
- `server.ts` repeats zod shapes that mirror `SearchInput` and `EditInput`. Check whether one schema can type both.
- `search.ts` `selectCandidates` builds `small` and `large` results with duplicated field lists.

**Done when.** A short note in `docs/reviews/` lists each candidate with its measured line savings and behavior risk. No code change in this plan.

---

## Direction (options, not problems)

- **Hooks on Windows.** `validateDurableRuntime` refuses `win32` (`src/hosts/hook-install.ts`), so Windows users get MCP but no prompt-box recall. The quoting in `recallHookCommand` and `shellWords` is POSIX-only. This needs a `cmd`-safe command form and a Windows CI run. Effort: M–L.
- **`doctor --fix`.** doctor already finds stale absolute paths after a Node upgrade, and the fix is always "rerun init". A `--fix` that reruns only the affected installer would save a step. Effort: M. Risk: it writes user configs, so it needs the same confirmation flow as `init`.
