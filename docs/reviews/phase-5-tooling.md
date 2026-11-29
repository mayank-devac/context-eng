# Phase 5 review: tooling

Scope: `scripts/**`, `.githooks/**`, `package.json` scripts, ESLint / Vitest / tsconfig, `test/tooling/**`.

## Result

| What | Before | After |
|---|---|---|
| Lint | not type-aware; `scripts/` not linted | type-aware for `src` + `test`; `scripts/*.mjs` linted too |
| Lint time | 0.7 s | 1.4 s |
| Comment-only `catch {}` | allowed | lint error (2 fixed in `install-git-hooks.mjs`) |
| Non-exhaustive `switch` over a union | allowed | lint error (`switch-exhaustiveness-check`) |
| Unawaited promise | allowed | lint error (`no-floating-promises`) |
| `npm run build` | left stale files in `dist/` after moves | deletes `dist/` first |
| Shared script helpers | repo root, git runner, frontmatter regex and "run when main" each written 2–3 times | one copy in `scripts/repo.mjs` |
| `sync-prompts.mjs` | one 70-line `sync()` loop | `readCopies` → `chooseSource` → rewrite, each named |

Tests: 342, all pass. Vitest wall time 3.9 s (was 2.7 s before the overhaul; the difference is the new property tests).

## Decisions

- **Type-aware lint is worth it here.** It adds about 0.7 s for the whole repo, under the plan's 10 s limit, and it is what makes exhaustive `switch` a checked rule instead of a convention. An `assertNever` helper is still useful for `switch` statements that must return.
- **The catch rule counts statements, not comments.** `catch { // ignore }` still swallows the error. `catch { return null; }` is allowed when `null` is the documented "failed" result (as in `scripts/repo.mjs` `git()`).
- **Test spawning left as is.** Spawning `node --import tsx` instead of the tsx CLI saves about 30 ms per spawn; not worth touching five test files.
- **`install-git-hooks` treats an absolute `core.hooksPath` that points at this repo's `.githooks` as ours** (it used to print "already set; left unchanged" for its own folder).

## Bug-to-test rows

| Commit | Test |
|---|---|
| `1743a4c`, `c8a5e9c` repo PreToolUse validators let chained commands through | `test/tooling/hook-scripts.test.ts` (kept as is) |
| `8c9244f` release script left a half-done release on Ctrl+C | not automated: needs a fake npm registry; the `trap` in `scripts/release.sh` is the guard |

## Left for later

- Done at the phase 4b merge: `scripts/release.sh` no longer rewrites a version in `src/mcp/server.ts`; the server reads `package.json`.
