# Decisions

Why the code is the way it is. Rules for agents live in `CLAUDE.md` / `AGENTS.md`; this file keeps the reasons. Newest first inside each section.

## Startup cost (2026-11-29, overhaul phase 6)

- **`cli/main.ts` imports each command's modules lazily.** The recall hook runs on every prompt with a 5 s budget. Loading the MCP SDK, zod and the installers it never uses was the largest fixed cost.
- **The MCP server answers the handshake before the TypeSafe key is read.** A macOS keychain read can wait on a permission dialog, and the host would time out the server. Only `memory_search` awaits the key. This is safe only because `loadTypeSafeApiKey` never rejects. Keep it that way, or attach a `.catch` where the promise is created.
- **The home-folder guard compares real paths on both sides.** `home` and the git top-level were real paths, but an MCP root was not, so a symlinked home slipped through (found by the phase 6 code review). `decideAutoBinding` takes a `realPath` function so it stays pure.
- **Per-host notes live in `HOST_SPECS` too** (`rules.globalNote`), not in an `id === "opencode"` branch of the pointer writer.
- **A write rewrites only its own scope's map files.** Rewriting both scopes read every category database twice per write.

## MCP (2026-11-29, overhaul phase 4b)

- **The MCP server binds a project by itself.** This reverses the older rule "an omitted `--project` means unbound; never use the working directory". Agents had to pass `projectPath` on almost every call and retry after `PROJECT_NOT_BOUND`, which was the longest part of their instructions. Now: explicit `projectPath` or `memory_bind`, else the client's only `file://` MCP root, else the git top-level of the server's working directory. Only the MCP server guesses; the engine and the CLI never do.
- **The home folder is never bound automatically**, as an MCP root or as a git top-level. A dotfiles repo in `~` would otherwise make every chat share one project.
- **Auto-bind runs once per server and caches even "found nothing".** A client that never answers `roots/list` would otherwise cost 2 s on every call. An explicit bind that lands while the roots request is pending wins.
- **`category` is optional for id-based tools** because ids are unique across all category databases (`Engine.locateById`).
- **The server reads its version from `package.json`.** The hard-coded `"0.2.0"` drifted, and the release script had to rewrite source code.

## CLI (2026-11-29, overhaul phase 4a)

- **One flag table, one `Command` union.** About 140 lines of `if (values.x !== undefined) throw …` checks made it easy to forget a command. Each command form now lists its flags in `ACCEPTS`, and `parseCommand` validates every value at the boundary.
- **Commands refuse flags they do not take.** Before, `mcp`, `doctor` and plain `init` ignored stray flags silently. Every launch command the installers and plugins write was checked to still parse.
- **The recall hook is a pure plan plus a thin shell.** It runs on every prompt with a 5 s budget; pure `planRecall` and `recallContext` are cheap to test with properties (token budget, skip rules).
- **Our marked block is "the first end marker that closes a start marker".** Taking the first start and first end marker deleted user text after a stray start marker (found by a phase 2 property test).

## Hosts (2026-11-29, overhaul phase 2)

- **`HOST_SPECS` holds every per-host fact.** "Where does Codex keep its skills" used to live in 3–5 files as `id === "codex"` checks. Code now switches on a spec field (`mcp.format`, `memory.kind`).
- **One owned-file installer** (`owned-files.ts`) with owner tags and rollback serves recall skills, postsession skills and OpenCode commands, which had three near-copies.
- **`doctor` reuses `init`'s config readers.** Two TOML/JSON readers had already disagreed once (`0728ab2`).
- **Paths are compared after resolving symlinks.** With the home folder as the project, the project-scope hook file is the global one under another spelling (`7a63b1e`).

## Retrieval (2026-11-29, overhaul phase 3)

- **The relevance gate lives in `retrieval.ts`, not `typesafe.ts`.** Gating is retrieval policy; `typesafe.ts` is only the HTTP client.
- **One key loader with an optional timeout.** Three loaders differed only in the timeout. The recall hook passes 500 ms so a locked keychain never stalls a prompt (`f292ae0`).
- **The keychain is read through the async API everywhere**, so the timeout can abort it.

## Memory (2026-11-29, overhaul phase 1)

- **An engine never changes project** (2026-12-22). One engine used to switch projects through `bind()`, and every MCP call shared it, so two parallel calls could write to, or search, each other's project. The binding is now `readonly` and `ProjectBinder` hands each call the engine of its own project. Serializing the calls was the alternative; it would have made every call wait for a slow Jev answer.
- **Engine binding is one union** (`unbound | bound{layout, store}`). Two nullable fields allowed "layout without catalog".
- **The millisecond→second timestamp repair runs once per database** (`PRAGMA user_version`), not as a full-table `UPDATE` on every open.
- **Legacy migration writes in place and is idempotent** (rows `OR IGNORE`, catalog written last) instead of copying through a temp folder. A failed run is invisible and the next open finishes it.
- **`limit` must be an integer 1–50.** `Math.min/Math.max` let `NaN` and `2.5` through.

## Tooling (2026-11-29, overhaul phase 5)

- **ESLint is type-aware.** It costs about 0.7 s for the whole repo and turns "exhaustive `switch`", "no floating promises" and "no comment-only `catch`" from conventions into checks.
- **`npm run build` deletes `dist/` first.** After files moved, stale `.js` files stayed in `dist/` and still shipped.
- **Scripts share `scripts/repo.mjs`** (repo root, git runner, frontmatter regex, run-when-main guard).

## Layout (2026-11-29, overhaul phase 0)

- **Folders by domain.** `src/cli/` (argument parsing, commands), `src/mcp/` (MCP server), `src/memory/` (SQLite engine and search), `src/retrieval/` (TypeSafe relevance gate, keychain, inspection), `src/hosts/` (installers and checks for Claude Code, Codex, Cursor, OpenCode), `src/lib/` (small helpers with no domain knowledge), `src/constants/` (strings shared by several folders). Tests mirror this under `test/`, plus `test/support/`, `test/invariants/`, `test/regressions/`, `test/tooling/`.
- **`src/cli-entry.ts` never moves.** Users' MCP configs and hooks contain the absolute path of `dist/cli-entry.js`.
- **Templates resolve through `packageRoot()`** (`src/lib/package-root.ts`). Before, four modules each used `new URL("../system_prompts/…", import.meta.url)`, which silently breaks when a module moves to another folder depth.
- **`src/index.ts` deleted.** `package.json` has no `main` or `exports`, so nothing outside the package could import it.

## Behavior (moved from `.agent/memory.md`)

- **CLI `recall`, MCP `memory_search` and the recall hook share `src/retrieval/retrieval.ts`**, so the Jev gate, the local fallback and the memory-context text cannot drift apart.
- **`package.json` exposes one executable, `context-eng`.** `recall` is its subcommand; a bare `recall` command is not supported.
- **Automatic recall fetches memories before every prompt**, and manual prompt-box recall stays available next to it (the user asked for both).
- **`init --prompt-reframe manual|off` installs the prompt-reframe skill plus a manual `prompt-enhance` hook** (2026-12-07). The hook fires only when a prompt starts with the skill's command and tells the model to return the rewrite, not run it. Its runtime (`prompt-enhance.ts`) is apart from the installer so the per-prompt hook loads no SQLite; the installer shares `installPromptHook` with recall, and both hooks share `prompt-event.ts`, so there is one copy of event parsing, command matching, ownership and duplicate-scope rules. It needs no `--project`, since it reads only the prompt. OpenCode gets a command instead.
- **`init --recall manual|automatic|off` manages the prompt hook on its own**, separate from MCP setup. It writes a durable runtime path and keeps unrelated host settings.

- **One statement per memory, not one sentence** (2026-12-22). Punctuation cannot count statements: `e.g. KindView` was refused, while "use X and prefer Y" passed as one. The calling agent judges short texts. From 251 to 800 tokens Jev is asked, and only its no refuses the memory; with no key, offline or on any Jev failure the 800-token limit is the only check. `CONTEXT_ENG_STATEMENT_CHECK=off` turns the question off. It is an environment variable because `init` keeps a server's `env`. The engine stays synchronous: `mcp/server.ts` asks before the write.

## Files and errors

- **Only `ENOENT` means "missing".** `readOptional` in `src/lib/fs.ts` returns `null` for a missing file and throws everything else. Treating `EACCES` as missing made `doctor` report a present-but-unreadable config as "not installed".
- **One atomic writer** (`writeConfigAtomically` in `src/lib/fs.ts`): unique temp name, `wx` flag, rename, keeps permission bits, follows symlinks. The older `map.ts` writer used `<file>.<pid>.tmp`, which two writes in one process could share.

## Tests

- **Property tests use `fast-check`** (devDependency). Each fixed bug from git history gets a property or the smallest regression test; the map is in `docs/bug-to-test.md`.

## Repository

- **`docs/` is tracked**, except personal notes, which `.gitignore` lists by name.
- **The live branch is `master`.** Local `main` is a stale September branch and is left alone.
