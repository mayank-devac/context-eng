# context-eng overhaul plan

**Status:** approved 2026-11-29 ("tweak the plan and go"). Tweaks are marked **[tweak]**.

## 1. Your goals, in my words

**The problem.** Small changes in `context-eng` cost too much. One fact (for example "where Codex keeps its skill files") lives in 3–5 files, flags combine into states nobody wrote down, and the same helper exists twice. You want to hand the repo over and get back one that is smaller, safer, and obvious to navigate.

**What "done" means to you, in priority order:**
1. Less code: aim for about half of `src/`, by deleting dead code, duplicates and needless layers. No cheating: no deleted tests, no disabled features, no flags hiding code.
2. Fewer bug classes and no obvious waste.
3. Flag soup replaced by explicit state models (Rule A).
4. Every bug fixed in git history gets a test that stops it from coming back.
5. Unstated assumptions written down, then enforced by types/tests, or shown broken and fixed.
6. Files where a newcomer looks first.
7. Clean, fast, minimal tests, scripts and config.

**How you want it run:** discover → plan (this) → parallel agents in separate git worktrees → I review every diff, run tests, merge → one commit per phase on the main branch → no leftover worktrees/branches. Rules A and B saved to `CLAUDE.md`/`AGENTS.md`; pitfalls to `CLAUDE.md` or `docs/decisions.md`; reports as Markdown in `docs/`.

**Where I might be misreading you (correct me if wrong):**
- "Merge into `main`": your live branch is **`master`** (origin/HEAD). Local `main` is a stale September branch with 22 old commits. I merge into `master` and leave `main` untouched.
- "Half of `src/`" is a target, not a promise. I will report the real number and will not drop behavior to reach it.
- Not installed in this session: `/Poteto`, `/thermo-nuclear-code-quality-review`, `/improve-codebase-architecture`. I use the installed `/deslop`, `/improve`, `/simplify` and `/code-review` instead.
- Commits get **no** `Co-Authored-By` line (your global `CLAUDE.md` rule). Nothing is pushed.

## 2. Decisions already made

| Topic | Decision |
|---|---|
| Property tests | Add `fast-check` 4.11 as a devDependency (you approved the download). |
| `docs/` in git | Track new docs; keep `docs/personal/`, `docs/plan_stages/` and your existing old files ignored by name. |
| Public paths that must not move | `dist/cli-entry.js` (written into users' MCP configs and hooks), `system_prompts/**`, plugin files, CLI flags, MCP tool names/schemas, error codes. |
| Merging | Each phase branch is squash-merged into `master` as one commit. Agents commit freely on their own branch. |
| Worktrees | `Agent` with `isolation: "worktree"`. Each agent first resets its branch to the current `master` SHA and symlinks `node_modules` from the main checkout. |

## 3. Phases

Time estimates are wall-clock for agent work.

### Phase 0 — Foundation (me, on `master`, ~35 min)
Mechanical setup so the parallel phases never edit the same files.
1. `.gitignore`: track `docs/`, keep personal files ignored. Commit `docs/discovery.md`, seed `docs/decisions.md`.
2. `npm install -D fast-check@4.11.0`.
3. Add Rule A, Rule B and known pitfalls to `CLAUDE.md` and `AGENTS.md`, **outside** the synced `context-eng:start/end` block.
4. Move files into the target layout (`git mv` + import fixes only, no logic changes):
   ```
   src/cli-entry.ts            (stays: public path)
   src/cli/        main.ts (was cli.ts), spawn-guard.ts, inspect-cli.ts
   src/mcp/        server.ts (was mcp.ts)
   src/memory/     engine, search, db, migrate, map, categories, text, tokens, paths
   src/retrieval/  retrieval, typesafe, secrets, inspect
   src/hosts/      harness, doctor, opencode, hook-install, postsession, recall-hook (was hooks.ts)
   src/lib/        fs.ts (atomic write, ENOENT-only optional read), errors.ts, json-config.ts
   src/constants/  strings.ts (markers from pointer-block.ts, owner tags, package name)   [tweak: limits stay in memory/categories.ts until phase 1 decides]
   test/           same folders + support/, invariants/, regressions/
   ```
   Every `new URL("../system_prompts/…", import.meta.url)` goes through one `packageRoot()` helper so moves cannot break template paths.
5. Add `npm run check` = typecheck + typecheck:test + lint + test + check:prompts + validate:plugins.
- **Done when:** `npm run check` passes; `npm run build && node dist/cli-entry.js --help` works; 308 tests still pass.

### Wave 1 — three agents in parallel (~60 min)

**Phase 1 — Memory core** (`src/memory/**`, `test/memory/**`, `test/invariants/memory.test.ts`, `test/regressions/memory.test.ts`)
- Engine binding as one union (`unbound | bound{layout, catalog}`) instead of two nullable fields.
- Delete dead code: `src/index.ts`, `openDb`, `parseTags`, `serializeTags`, `countEligible`.
- One copy each of `labelsFromRow`, ms→s conversion, `round`; merge `locate` and `locateByLine`; collapse the duplicated scope branches in `map()` / `listCategoryNames()`.
- Run the ms→s timestamp repair once per database (`PRAGMA user_version`), not on every open.
- Fix the `limit` invariant (`NaN`/`2.5` currently bypass the 50-hit cap).
- `map.ts` writes through `lib/fs.ts` atomic writer.
- Keep `Engine` public methods unchanged (wave 2 depends on them).
- **[tweak]** `EngineOptions`: drop `deferProject`; `projectPath` present = bound, absent = unbound. Update the `new Engine(...)` call sites (moved here from phase 4 so only one phase edits the engine).
- **[tweak]** Add `Engine.locateById(id)`: find a memory by id across every category database, so agents need not pass a category (used by phase 4b).

**Phase 2 — Host integration** (`src/hosts/**` except `recall-hook.ts`, `src/lib/json-config.ts`, `test/hosts/**`, host invariant/regression tests; minimal call-site edits in `src/cli/main.ts` allowed)
- One `HOST_SPECS` table holds every per-host fact (`issue.md` item 1). Goal: no `id === "codex"` checks outside it.
- `HarnessWrite` → `status: "not_installed" | "not_selected" | "failed" | "kept" | "unchanged" | "written"` with an exhaustive formatter.
- `FileSnapshot`, `OpencodeConfig`, `existingOpencodeServer` → discriminated unions.
- One owned-skill installer shared by recall, postsession and OpenCode commands.
- `doctor` reuses the init parsers (no second TOML/JSON reader); only `ENOENT` counts as missing.
- Accept pre-detected hosts so `init` detects once (`issue.md` item 2).

**Phase 3 — Retrieval** (`src/retrieval/**`, `src/cli/inspect-cli.ts`, tests; minimal call-site edits allowed)
- One TypeSafe key loader with an optional timeout, replacing three.
- Retrieval outcome as a union (`local | evaluated | fallback{reason}`), shared by MCP, CLI recall and `inspect`.
- One `isRecord` (from `lib/json-config.ts`), one `errorMessage` (from `lib/errors.ts`).

### Wave 2 — three agents in parallel (~45 min)

**Phase 4a — CLI entry points** (`src/cli/**`, `src/hosts/recall-hook.ts`, `src/cli-entry.ts`, their tests)
- Command table: each command declares its allowed flags; one validator replaces ~140 lines of hand checks. `Command` union with exhaustive dispatch.
- Recall hook: pure `decide(event) → usage | found | empty | error` plus a thin I/O shell.
- Pointer writers (Cursor/Claude/Codex/OpenCode) driven by `HOST_SPECS`.

**[tweak] Phase 4b — MCP: fewer rules for agents** (`src/mcp/**`, `test/mcp/**`, the synced instructions block in `system_prompts/AGENTS.md` and its copies)
Goal from your brief: agents should not need a long list of constraints. Every old parameter keeps working; nothing is renamed.
- Auto-bind the project safely: explicit `projectPath` wins; else the client's MCP `roots` when there is exactly one `file://` root; else the git top-level of the server's working directory when it is not the home folder. Only then `PROJECT_NOT_BOUND`.
- `category` / `currentCategory` become optional on edit, promote, demote and delete when `id` is given (`Engine.locateById`).
- `scope` on `memory_create` defaults to `project` when bound.
- Tool descriptions say what an agent must know, not how Jev batches work.
- Remove the 22 conditional-spread lines; read the server version from `package.json` (invariant test).
- Shrink the synced "Memory (context-eng)" block to match (sync-prompts copies it).

**Phase 5 — Tooling** (`scripts/**`, `.githooks/**`, `package.json` scripts, `vitest`/`eslint`/`tsconfig` configs, `test/tooling/**`)
- ESLint: ban empty `catch`, require `consistent-type-imports` (exists), add exhaustiveness enforcement (type-aware lint only if it stays under ~10 s; else an `assertNever` helper).
- Trim `sync-prompts.mjs` / `validate-plugins.mjs` duplication; keep their CLI behavior.
- Measure and cut test runtime hot spots.

### Wave 3 — Phase 6: reviews, docs, cleanup (me, ~60 min)
1. Run `/deslop`, `/simplify`, `/code-review` (high) on the full diff since `ee5c230`; run `/improve` for a read-only report. Apply in-scope fixes. Reports go to `docs/reviews/*.md`.
2. Write `docs/architecture.md` (replaces `.agent/repo_map.md`), `docs/invariants.md`, `docs/bug-to-test.md`, `docs/decisions.md`, `docs/summary.md` (before/after numbers).
3. Move `plans/` and `issue.md` into `docs/history/`; fold `.agent/memory.md` into `docs/decisions.md`; remove repetition between `README.md` and `INSTALL.md`.
4. Delete all phase worktrees and branches. Final `npm run check` + smoke test.

## 4. Bug-to-test map (each becomes a regression or property test)

| Commit | Test idea | Phase |
|---|---|---|
| `68f0049` `a1454e5` | spawn depth never exceeds `MAX_DEPTH` for any env value (property); `cli-entry` keeps its shebang; durable launch never uses `npx` | 4a |
| `5845290` | Windows: `cmd /c npx` unwrapped; `.cmd`/`.exe` runners flagged (`path.win32`) | 2 |
| `199e4d2` | OpenCode entry with extra user keys + same command → `unchanged`; replace keeps user keys | 2 |
| `07e1901` | `type: "remote"` OpenCode server → doctor `ok` | 2 |
| `696b055` | JSONC with comments/trailing commas parses; rewrite refused with hand-edit message | 2 |
| `0728ab2` | doctor and init agree on the OpenCode server for any config (property) | 2 |
| `b72a31c` | `fillTemplate("{{x}}", {x: v}) === v` for any string `v` (property) | 2 |
| `031d00d` | postsession prompt text ends with its trailing space | 4a |
| `01462be` | doctor warns when the loaded OpenCode rules file lacks the marker | 2 |
| `77ef785` | hook context ≤ 1,800 tokens for any memories (property); owner flag survives any shell suffix (property); shared `settings.json` duplicate refused | 2 / 4a |
| `f292ae0` | automatic recall skips `/x`, `$x`, one-word prompts (property); keychain read capped at 500 ms | 3 / 4a |
| `1743a4c` `c8a5e9c` | already covered by `test/hook-scripts.test.ts`; keep and map | 5 |
| ms→s timestamps | stored timestamps are always seconds after open (property) | 1 |

## 5. Invariants to enforce (full list with status goes to `docs/invariants.md`)

1. A memory lives in exactly one category database (move is atomic).
2. Staging ⇔ `chat_id = 'staging'`; only built-in durable categories auto-promote.
3. Label table rows equal the row's parsed label columns; FTS mirrors `memories`.
4. Search returns ≤ `limit` hits and ≤ 4,000 tokens; `limit` is an integer 1–50. **Suspected counterexample: `NaN`, `2.5`.**
5. Project-scope calls on an unbound engine fail with `PROJECT_NOT_BOUND` (made a type error where possible).
6. Category canonicalization is idempotent; one database file per canonical name.
7. Jev sees ≤ 90 candidates in batches ≤ 30; scores are in [0, 1]; score count matches.
8. Marked-block upsert is idempotent and preserves text outside the markers.
9. Installers only change files carrying their owner tag; a failed install rolls back.
10. Config edits keep unrelated JSON/TOML keys.
11. MCP server version equals `package.json` version. **Suspected counterexample: hard-coded `"0.2.0"`.**
12. **[tweak]** Memory ids are unique across all category databases (needed for `locateById`).

## 6. Verification

- Per phase, fastest proof first: `npm test -- test/<area>` while working, then `npm run check` before the merge.
- Never `npx context-eng` inside this repo (fork-bomb pitfall).
- After each merge on `master`: `npm run check`, `npm run build`, smoke run with a temp home:
  `CONTEXT_ENG_HOME=$(mktemp -d) node dist/cli-entry.js recall --query test --local` and `node dist/cli-entry.js doctor`.
- Final numbers (lines, files, tests, runtime) recorded in `docs/summary.md` against the baseline in `docs/discovery.md` (17,428 tracked lines; `src` 5,717 in 27 files; 308 tests; vitest 2.7 s).

## 7. Out of scope

- `.agents/skills/hook-development/**` and `.agents/skills/typesafe-ai/**` (vendored skills), the stale `main` branch, the `.tgz` files in the repo root (yours, ignored).
- Behavior changes users would notice, except the bug fixes listed above and the backward-compatible MCP defaults in phase 4b.