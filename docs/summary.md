# Overhaul summary: before and after

Before is `ee5c230`, the last commit before the overhaul (numbers from `docs/discovery.md`). After is `master` at the end of phase 6. Line counts are `wc -l`; tracked lines leave out `package-lock.json`.

## Numbers

| Measure | Before | After | Change |
|---|---|---|---|
| `src/` lines | 5,717 | 5,091 | **−626 (−11%)** |
| `src/` files | 27 | 37 | +10 (smaller files, one job each) |
| `test/` lines | 4,752 | 6,130 | +1,378 |
| Test files | 20 | 36 | +16 |
| Tests | 308 | 428 | +120 (none deleted) |
| `vitest` duration | 2.70 s | 2.8 s | about the same, with 39% more tests |
| `npm test` wall clock | 8.2 s | 3.0 s | −63% (no build before tests) |
| `scripts/` lines | 683 | 677 | −6, plus a shared `repo.mjs` |
| Tracked lines | 17,428 | 19,236 | +1,808: tests and `docs/` (1,730 lines that did not exist) |
| Property-based tests | 0 | yes (`fast-check`, in `test/invariants/`) | new |
| One command for every check | no | `npm run check` | new |

### `src/` by area (phase 0 layout → now)

| Area | Before | After | Note |
|---|---|---|---|
| `memory/` | 2,228 | 1,805 | −19% |
| `hosts/` | 1,429 | 1,218 | −15%; every per-host fact is in `HOST_SPECS` |
| `retrieval/` | 651 | 491 | −25% |
| `cli/` | 830 | 848 | +2%; flag checks became a table plus types |
| `mcp/` | 394 | 541 | +37%; auto-bind is new behavior (pure decision + I/O shell) |
| `lib/` + `constants/` | 171 | 169 | shared helpers |

## The honest part: "about half" was not reached

The brief's target was about half of `src/`. The overhaul reached −11%. Why:

- **Two phases added behavior on purpose.** Phase 4b added MCP auto-bind (+150 lines) so agents need fewer rules. Phase 4a turned ~140 lines of hand-written flag checks into a table plus explicit types (`Command`, `RecallPlan`, `RecallContext`). Those types are what Rule A asks for.
- **Little dead code was left.** The duplicates were real (3 key loaders, 2 config readers, 3 owned-file installers, 4 JSON writers) but small. What is left is behavior the tests pin: three config formats, install rollback, the OpenCode rules fallback, the terminal menu.
- **No cheating.** Packing code into dense lines or dropping features would have reached the number. Neither was done.

The next round of cuts is scoped in `docs/reviews/improve.md`, plan 5: `engine.ts`, `search.ts` and `server.ts` hold 27% of `src/`.

## Biggest simplifications

1. **One `HOST_SPECS` table** (`src/hosts/specs.ts`). "Where does Codex keep its skills" used to live in 3–5 files as `id === "codex"` checks; no such check is left outside the table.
2. **One `Command` union and one flag table** (`src/cli/commands.ts`). Every command refuses flags it does not take, and dispatch is an exhaustive `switch`.
3. **Explicit state models** instead of flags:
   - engine binding `unbound | bound`
   - retrieval outcome `local | evaluated | fallback`
   - host install outcome (6 states)
   - auto-bind `untried | tried`
   - recall plan `skip | usage | recall`
   - `init` mode `ask | yes | headless`
   - OpenCode config `absent | broken | found`
   - file snapshot `missing | file | other | symlink`
4. **One of each helper:**
   - one TypeSafe key loader (was 3)
   - one config reader per format, shared by `init` and `doctor` (they had already disagreed once)
   - one owned-file installer with rollback (was 3)
   - one atomic writer, `toJson`, `readPrompt`, `isFile` / `isDirectory`, `errorMessage`, `assertNever`
5. **Folders by domain**: `cli/ mcp/ memory/ retrieval/ hosts/ lib/ constants/`. Tests mirror them, plus `invariants/` and `regressions/`.
6. **Faster startup.**
   - The recall hook (every prompt) no longer loads the MCP SDK, zod or the installers.
   - The MCP handshake no longer waits on the keychain.
   - A write rewrites only its own scope's map files.
   - The ms→s timestamp repair runs once per database, not on every open.
7. **Tooling.**
   - Type-aware ESLint (exhaustive switches, no floating promises, no comment-only catch).
   - `npm run build` cleans `dist/`.
   - `npm run check` runs every gate.
   - The release script no longer edits source code.

## Bugs and invariants

- **Bug-to-test map** (`docs/bug-to-test.md`): 11 fixes from git history and 12 bugs found during the overhaul each have a test that fails if the bug returns.
- **Invariants** (`docs/invariants.md`): 12 written down.
  - 1 proven by types (an unbound engine cannot reach project storage) and also tested.
  - 3 with counterexamples found and fixed: `limit` of `NaN`/`2.5`, the marked-block upsert deleting user text, the hard-coded MCP version.
  - The other 8 tested, several with property tests.
- **Phase 6 code review** (`docs/reviews/code-review.md`): one more real bug, a symlinked home could be auto-bound, plus 5 smaller ones. All fixed with tests.

## Where things are

| You want | Read |
|---|---|
| How the code is laid out | `docs/architecture.md` |
| Why a decision was made | `docs/decisions.md` |
| Rules for every change | `CLAUDE.md` / `AGENTS.md` (Rule A, Rule B, pitfalls) |
| What each phase did | `docs/reviews/phase-*.md` |
| Review passes | `docs/reviews/{deslop,simplify,code-review,improve}.md` |
| The original plan and handoff notes | `docs/history/` |
