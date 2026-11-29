# Decisions

Why the code is the way it is. Rules for agents live in `CLAUDE.md` / `AGENTS.md`; this file keeps the reasons. Newest first inside each section.

## Layout (2026-11-29, overhaul phase 0)

- **Folders by domain.** `src/cli/` (argument parsing, commands), `src/mcp/` (MCP server), `src/memory/` (SQLite engine and search), `src/retrieval/` (TypeSafe relevance gate, keychain, inspection), `src/hosts/` (installers and checks for Claude Code, Codex, Cursor, OpenCode), `src/lib/` (small helpers with no domain knowledge), `src/constants/` (strings shared by several folders). Tests mirror this under `test/`, plus `test/support/`, `test/invariants/`, `test/regressions/`, `test/tooling/`.
- **`src/cli-entry.ts` never moves.** Users' MCP configs and hooks contain the absolute path of `dist/cli-entry.js`.
- **Templates resolve through `packageRoot()`** (`src/lib/package-root.ts`). Before, four modules each used `new URL("../system_prompts/…", import.meta.url)`, which silently breaks when a module moves to another folder depth.
- **`src/index.ts` deleted.** `package.json` has no `main` or `exports`, so nothing outside the package could import it.

## Behavior (moved from `.agent/memory.md`)

- **CLI `recall`, MCP `memory_search` and the recall hook share `src/retrieval/retrieval.ts`**, so the Jev gate, the local fallback and the memory-context text cannot drift apart.
- **`package.json` exposes one executable, `context-eng`.** `recall` is its subcommand; a bare `recall` command is not supported.
- **Automatic recall fetches memories before every prompt**, and manual prompt-box recall stays available next to it (the user asked for both).
- **`init --recall manual|automatic|off` manages the prompt hook on its own**, separate from MCP setup. It writes a durable runtime path and keeps unrelated host settings.

## Files and errors

- **Only `ENOENT` means "missing".** `readOptional` in `src/lib/fs.ts` returns `null` for a missing file and throws everything else. Treating `EACCES` as missing made `doctor` report a present-but-unreadable config as "not installed".
- **One atomic writer** (`writeConfigAtomically` in `src/lib/fs.ts`): unique temp name, `wx` flag, rename, keeps permission bits, follows symlinks. The older `map.ts` writer used `<file>.<pid>.tmp`, which two writes in one process could share.

## Tests

- **Property tests use `fast-check`** (devDependency). Each fixed bug from git history gets a property or the smallest regression test; the map is in `docs/bug-to-test.md`.

## Repository

- **`docs/` is tracked**, except personal notes, which `.gitignore` lists by name.
- **The live branch is `master`.** Local `main` is a stale September branch and is left alone.
