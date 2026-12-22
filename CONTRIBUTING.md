# Contributing to context-eng

This guide is for developers changing context-eng itself. If you only want to install it, read [INSTALL.md](INSTALL.md).

## Quick start

You need **Node.js 20 or newer** and git.

```bash
git clone https://github.com/mayank-devac/context-eng
cd context-eng
npm install        # also enables the pre-commit hook (.githooks/)
npm run check      # everything should pass before you change anything
```

## The dev loop

| Step | Command |
|---|---|
| Run the CLI from source | `npx tsx src/cli-entry.ts <command>` |
| Run the built CLI | `npm run build`, then `node dist/cli-entry.js <command>` |
| Start the MCP server | `npm run mcp` (source) or `npm start` (built) |
| Run some tests | `npm test -- test/engine.test.ts` |
| Before calling work done | `npm run check` |

`npm run check` runs, in order: `typecheck`, `typecheck:test`, `lint`, `test`, `check:prompts` and `validate:plugins`.

> **Never run `npx context-eng` inside this repository.** npx then starts this folder's own code, and it once fork-bombed the machine. Use `node dist/cli-entry.js` or `npx tsx src/cli-entry.ts`.

## Use your checkout in your own agent (dogfooding)

```bash
npm run init
```

This builds `dist/` and writes absolute `node` + `dist/cli-entry.js` launches into each app you pick. From then on:

- After changing code, run `npm run build` and restart the app.
- If the build is broken, memory is broken in every app that points here.
- `context-eng doctor` (or `node dist/cli-entry.js doctor`) checks that every entry is `ok`.

To try hooks in a throwaway project instead of your live setup, see the README section "Test an unpublished checkout".

## Where things live

| Read this | For |
|---|---|
| [docs/architecture.md](docs/architecture.md) | Source map: which file to change for what |
| [docs/invariants.md](docs/invariants.md) | Rules the code must never break |
| [docs/bug-to-test.md](docs/bug-to-test.md) | Each past bug and the test that guards it |
| [docs/decisions.md](docs/decisions.md) | Why each decision was made |
| [plugins/context-eng/README.md](plugins/context-eng/README.md) | Plugin layout per app |
| [CLAUDE.md](CLAUDE.md) / [AGENTS.md](AGENTS.md) | Rules for coding agents working here (they apply to humans too) |

## Code rules

The full list is in [CLAUDE.md](CLAUDE.md) under "Engineering rules". The short version:

1. **Explicit state.** Use a discriminated union, reducer or state table for async flows, multi-step work, or 3+ related flags. A `switch` over a union is exhaustive and ends with `assertNever`.
2. **Validate at the edges.** CLI flags, MCP input, env vars and files from disk get checked and fail fast.
3. **Pure logic apart from side effects.** Keep file, network and database writes out of decision code.
4. **Idempotent writers.** Installers and config writers must be safe to rerun.
5. **Never swallow errors.** No empty `catch {}`. Log error names and codes, never secrets or raw user text.
6. **Test behavior, not internals.**

## Common traps

- **New CLI flag:** add it to `ACCEPTS` in `src/cli/commands.ts`. Each command refuses flags it doesn't list. Then check that every launch command the installers write (`mcp`, `hook …`, `postsession …`) still parses.
- **Per-host fact** (config path, rules file): add it to `HOST_SPECS` in `src/hosts/specs.ts`, never as an `id === "codex"` check.
- **Templates:** resolve `system_prompts/` through `packageRoot()` (`src/lib/package-root.ts`), never with a relative `new URL("../…")`.
- **Don't move `src/cli-entry.ts`.** `dist/cli-entry.js` is written into users' MCP configs and hooks.
- **MCP tools that read project memory** must use the engine returned by `await binder.engineFor(projectPath, scope)`.
- **Tests that start the MCP server without `--project`** must use a `cwd` outside any git repo, or it binds this repo.
- **Paths under a symlinked home:** compare real paths (`resolveProjectPath`), not strings.
- **`??` treats JSON `null` as missing.** Use `!== undefined` when `null` must count.

## Prompt files

The same prompt text is copied into several files, one per app. Edit **one** copy and commit: the pre-commit hook copies it to the rest.

- `npm run check:prompts` reports drift.
- `npm run sync:prompts` syncs without committing.
- After one sync, editing the source again needs `node scripts/sync-prompts.mjs --from <file>`.
- New rules for agents go **outside** the `<!-- context-eng:start -->` … `<!-- context-eng:end -->` block, because that block is copied into 7 files.

The list of shared files is in the README section "Prompt files".

## Commits and pull requests

- The live branch is `master`. Local `main` is a stale branch; leave it alone.
- Branch off `master` for each change and keep unrelated changes out.
- Add or update a test for each bug fix, and add the bug to [docs/bug-to-test.md](docs/bug-to-test.md).
- `npm run check` must pass before you open a PR.

## Releasing (maintainers)

```bash
npm run release              # patch bump
npm run release -- minor     # or major, or an exact version
```

`scripts/release.sh` checks the npm login and branch, runs every check, bumps all version fields, builds, and asks before it commits, tags, publishes and pushes. See the README section "Release".
