# Phase 1 review: memory core

Scope: `src/memory/**`, `test/memory/**`, `test/support/**`, `new Engine(...)` call sites, memory invariant and regression tests.

## Result

| File | Before | After |
|---|---:|---:|
| `engine.ts` | 767 | 519 |
| `search.ts` | 613 | 457 |
| `db.ts` | 209 | 239 |
| `text.ts` | 158 | 145 |
| `map.ts` | 161 | 137 |
| `migrate.ts` | 125 | 98 |
| `paths.ts` | 99 | 80 |
| `categories.ts`, `tokens.ts` | 96 | 96 |
| **Total** | **2,228** | **1,771** (−21 %) |

Tests: 308 → 326 (no test removed). `npm run check` passes.

`db.ts` grew because it now owns `toMemory`, `toSeconds` and the label writer, which `engine.ts` and `migrate.ts` each had their own copy of, plus the once-per-database timestamp repair.

The plan's "about half" target was not reached. What is left in `search.ts` and `engine.ts` is real ranking and validation logic; cutting more would mean denser code, not less of it.

## Plan items

| Item | Status |
|---|---|
| Engine binding as one union | Done: `Binding = unbound \| bound{layout, store}` replaces `projectLayout` + `projectCatalog` nullable pair. |
| `EngineOptions`: drop `deferProject` | Done: `projectPath` present = bound at open, absent = unbound. Call sites in `cli/main.ts` updated. |
| `Engine.locateById(id)` | Done. Every id-based method also takes `category: undefined` to search all category databases (needed by phase 4b). |
| Dead code (`openDb`, `parseTags`, `serializeTags`, `countEligible`) | Deleted. |
| One copy of `labelsFromRow`, ms→s conversion, `round`; merge `locate` / `locateByLine`; collapse `map()` / `listCategoryNames()` scope branches | Done. At merge, `round` and the 90-candidate Jev cap (`MAX_JEV_EVALUATE_COUNT`, now in `categories.ts`) also lost their copies in `src/retrieval`. |
| ms→s repair once per database (`PRAGMA user_version`) | Done in `openCategoryDb`. |
| `limit` invariant (`NaN`, `2.5`) | Fixed: `normalizeSearch` throws `INVALID_LIMIT` for anything but an integer 1–50. CLI and MCP already validated the same range, so only library callers see it. |
| `map.ts` writes through the atomic writer | Done (`writeConfigAtomically`). |
| Public `Engine` methods unchanged | Yes; id-based methods widened `category` to `Category \| undefined`. |

## Other changes

- **Legacy v1 migration writes in place.** The temp-folder-then-rename copy is gone. Rows are inserted with `OR IGNORE` and the catalog is written last, so a failed run is invisible and the next open finishes it (idempotent instead of transactional).
- **One `sources()` selector** feeds search, `locate` and `categoryDatabasePath`.
- **`Layout` types come from `ReturnType<typeof layoutFor>`**, so the paths and their type cannot drift.

## Invariants (plan section 5)

All in `test/invariants/memory.test.ts`, as fast-check properties:

| # | Invariant | Status |
|---|---|---|
| 1 | A memory lives in exactly one category database; a failed move leaves it in the source | tested |
| 2 | Staging ⇔ `chat_id = 'staging'`; only built-in durable categories auto-promote | tested |
| 3 | Label rows equal the parsed label columns; FTS mirrors `memories` | tested |
| 4 | Search returns ≤ `limit` hits and ≤ 4,000 tokens; `limit` is an integer 1–50 | counterexample found (`NaN`, `2.5`), fixed, tested |
| 5 | Project-scope and id calls on an unbound engine fail with `PROJECT_NOT_BOUND` and create no project folder | tested |
| 6 | Category canonicalization is idempotent; one database file per canonical name | tested |
| 12 | Memory ids are unique across all category databases; `locateById` finds any memory | tested |

## Bug-to-test rows

| Bug | Test |
|---|---|
| ms→s timestamps | `test/invariants/memory.test.ts` "repairs any mix of second and millisecond timestamps…"; `test/regressions/memory.test.ts` "runs once per database instead of on every open" |
| `limit` bypass | `test/regressions/memory.test.ts` "rejects NaN and fractional limits…" |
| Labels with commas indexed differently from what the memory reports | `test/regressions/memory.test.ts` "labels containing commas" (3 tests) |
| `map.ts` `<file>.<pid>.tmp` collision, symlinked map replaced by a file | `test/regressions/memory.test.ts` "map file writes" (2 tests) |

## Pitfalls

- Every id-based tool needs a bound engine, even for a global memory: `locate` reads project before global (search precedence). Phase 4b's auto-bind removes most `PROJECT_NOT_BOUND` errors.
- `INVALID_CATEGORY` from `locate` now names the canonical (lower-case) category, like search always did. Before, `locate` echoed the caller's spelling.
