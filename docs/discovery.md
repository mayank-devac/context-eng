# Discovery notes (before the overhaul)

Written on 2026-11-29, before any code changed. Baseline commit: `ee5c230` on `master`.

## What the project is

`context-eng` is a local memory router for coding agents. It stores one-statement memories in
SQLite (one database per category, FTS5 search) and exposes them over MCP and a CLI.

- CLI commands: `mcp`, `init`, `recall`, `hook`, `postsession` (legacy no-op), `doctor`.
- Hosts it installs into: Claude Code, Codex, Cursor, OpenCode, Antigravity (plugin only).
- Optional semantic gate: TypeSafe "Jev" API scores search candidates; local FTS is the fallback.
- Prompt text is copied into many host files; `scripts/sync-prompts.mjs` keeps the copies equal
  and runs from the pre-commit hook.

## Stack

| Part | Choice |
|---|---|
| Language | TypeScript, ESM, `NodeNext`, `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` |
| Runtime | Node >= 20 |
| Storage | `better-sqlite3` + FTS5, WAL mode |
| Protocol | `@modelcontextprotocol/sdk`, `zod` 4 |
| Secrets | `@napi-rs/keyring` (OS keychain) |
| Tests | `vitest` 5, 19 test files |
| Lint | `eslint` 10 + `typescript-eslint` (not type-aware) |

## Baseline numbers

| Metric | Value |
|---|---|
| Tracked files | 132 |
| Tracked lines (no `package-lock.json`) | 17,428 |
| TypeScript lines | 10,478 (`src` 5,717 in 27 files; `test` 4,752 in 20 files) |
| Markdown lines | 4,782 |
| Scripts / JS / shell lines | 1,731 |
| Tests | 308 passing |
| `vitest` duration | 2.70 s (`npm test` wall clock 8.2 s) |
| Commits | 45 |

## Where the code is hard to work in

### Implicit state (flags instead of one state model)

- `Engine` keeps `projectLayout: Layout | null` and `projectCatalog: Db | null` as two separate
  nullable fields. Options `projectPath`, `deferProject` and `refreshMaps` combine into states
  that are hard to read.
- `HarnessWrite` has five optional flags (`installed`, `skipped`, `error`, `unchanged`,
  `preserved`). `formatHarnessReport` depends on the order of its `if` checks.
- `FileSnapshot` (`kind?`, `mode?`, `linkTarget?`), `OpencodeConfig` (`found`, `value?`,
  `error?`) and `existingOpencodeServer` (`found`, `value?`) are the same pattern.
- The recall hook builds a `context` object and then changes its `status` field later.
- `cli.ts` `main()` checks flags with about 140 lines of hand-written "this command does not
  accept X" conditions.

### Duplication

- Facts about each host are spread over `harness.ts`, `cli.ts`, `hooks.ts`, `hook-install.ts`
  and `postsession.ts` as `id === "..."` checks (see `docs/history/issue.md`).
- Skill folder and file names per host: in `hook-install.ts` and in `postsession.ts`.
- Codex TOML section lookup: in `harness.ts` and in `doctor.ts`.
- `mcpServers` lookup: in `harness.ts` and in `doctor.ts`.
- `readOptional` x2, `isRecord`/`plainObject` x2, `round` x2, `labelsFromRow` x2,
  millisecond-to-second conversion x2, atomic file write x2 (the `map.ts` one is weaker).
- Three TypeSafe key loaders (`loadTypeSafeApiKey`, `loadTypeSafeApiKeyWithin`,
  `resolveTypeSafeApiKey`).
- Input validation twice: `zod` in `mcp.ts` and by hand in `search.ts`.
- 22 lines of `...(x !== undefined ? { x } : {})` in `mcp.ts`.
- 13 copies of `error instanceof Error ? error.message : String(error)`.
- `init` detects installed hosts three times.

### Dead code

- `src/index.ts`: `package.json` has no `main` or `exports`, so nothing can import it.
- `openDb`, `parseTags`, `serializeTags`, `countEligible`: never used.
- `writeCursorRule`, `writeClaudeRule`, `resolveCursorRuleScope`: used only by tests.

### Possible bugs and broken assumptions (to confirm with tests)

- Search `limit` is clamped with `Math.min/Math.max`; `NaN` or `2.5` from a library caller
  passes through, so the hit cap does not hold.
- The MCP server reports version `"0.2.0"` as a literal; it can drift from `package.json`.
- `doctor` treats any read error (for example `EACCES`) as "file missing".
- `map.ts` writes through `<file>.<pid>.tmp`; two writes in one process can collide, and it
  does not follow symlinks like the config writer does.
- `openCategoryDb` runs a full-table millisecond-to-second `UPDATE` on every open.
- `durableMcpRuntime` swallows the reason it fell back to `npx`.

### Organization

- `docs/` is in `.gitignore` because it holds personal notes (`docs/personal/`,
  `docs/plan_stages/`, old drafts).
- Design notes are scattered: `plans/`, `issue.md`, `.agent/repo_map.md`, `.agent/memory.md`.
- `README.md` (612 lines) repeats much of `INSTALL.md` (252 lines).

## Bug-fix commits found in history

| Commit | Bug |
|---|---|
| `68f0049`, `a1454e5`, `6c18307` | `npx context-eng` inside this repo started the local package and fork-bombed the Mac |
| `5845290` | Windows fell back to npx; doctor reported `cmd /c` as a missing path |
| `199e4d2` | OpenCode entry with extra user settings counted as "different" |
| `07e1901` | doctor rejected `type: "remote"` OpenCode servers |
| `696b055` | OpenCode `.json` files with comments failed to parse |
| `0728ab2` | doctor and init used different OpenCode server lookups |
| `b72a31c` | `$&` and `$$` in template values were corrupted by `String.replace` |
| `031d00d` | trailing space lost in the postsession init prompt |
| `01462be` | OpenCode stopped seeing the instructions pointer after `AGENTS.md` was created |
| `77ef785` | oversized single memory dropped instead of shortened; owner flag lost with `2>/dev/null`; duplicate recall via shared `settings.json` |
| `f292ae0` | automatic recall was noisy and could hang on the keychain |
| `1743a4c`, `c8a5e9c` | repo PreToolUse validator scripts let chained commands through |
| `8c9244f` | release script left a half-done release on Ctrl+C |

## Pitfalls to remember

- The `<!-- context-eng:start -->` ... `<!-- context-eng:end -->` block in `CLAUDE.md` and
  `AGENTS.md` is synced into 7 files by the pre-commit hook. New rules go outside it.
- Never launch context-eng through `npx` inside this repo (fork bomb, 2026-11-24).
- The live branch is `master`. Local `main` is a stale September branch (22 old commits).
- The pre-commit hook runs `sync-prompts --stage` and `validate-plugins`.
- `system_prompts/` ships in the npm package; runtime code reads templates from it.
