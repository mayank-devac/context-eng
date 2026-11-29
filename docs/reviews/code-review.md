# /code-review (high)

Range: `ce9ff17^..master`, the whole overhaul (55 files in `src/`, +4,429 / −5,078).

Method: four passes over the diff:
1. Line-by-line scan of each changed hunk and its enclosing function.
2. Removed-behavior audit: for each deleted guard, find where it comes back.
3. Cross-file trace of callers and callees.
4. A check against the `CLAUDE.md` rules.

Areas read in full: memory engine, migration, database, MCP server and binder, recall hook, CLI parser and `init`, host installers, pointer writer, doctor.

## Findings

| # | Severity | Where | Problem | Outcome |
|---|---|---|---|---|
| 1 | important | `src/mcp/bind-decision.ts` `awayFromHome` | The "never bind the home folder" check compared path strings. `home` was a real path, but a client's MCP root was not, so under a symlinked home (or `/tmp` vs `/private/tmp`) the server could bind `~`. Every chat would then share one project. | **Fixed.** `AutoBindFacts.realPath` resolves both sides; the binder passes `resolveProjectPath`. New test: "refuses a root that reaches the home folder through a symlink". |
| 2 | pre-existing | `src/memory/engine.ts` `locate` | With no project bound, the id-based tools refuse even a global memory. | **No code change.** This is invariant 5 by design: an id may be in either scope, so an unbound lookup cannot say "not found". The README line "Global-only calls always work" overclaimed; it now names the id-based tools as the exception. |
| 3 | nit | `src/cli/main.ts` `runMcp` | The evaluator promise is created early and awaited later. A rejection in between would be unhandled and kill the server. The `TypeSafeRelevanceEvaluator` constructor can already throw. | **Fixed.** A `.catch` logs the error name and falls back to a local-only evaluator. |
| 4 | nit (rule) | `src/cli/pointers.ts` `writeGlobalPointer` | `host === "opencode"` check outside `HOST_SPECS`, against the `CLAUDE.md` pitfall. | **Fixed.** New `rules.globalNote` field on the OpenCode spec. No `id === "<host>"` check is left outside `specs.ts`. |
| 5 | nit | `src/cli/pointers.ts` `writePointers` | `init --cursor-only --scope both` without `--project` wrote the global file, then failed. | **Fixed.** `commands.ts` refuses it at parse time, only for hosts that have a project rules file (Codex and OpenCode keep working without `--project`). Test added. |
| 6 | nit | `src/cli/init.ts` `InitMode` | The doc said `headless` changes no global file, but `init --recall` without a terminal installs into every detected host. | **Fixed (comment).** Behavior is unchanged on purpose: a user-visible change is out of scope. |
| 7 | nit | `src/hosts/doctor.ts` `codexServer` | A TOML-only escape (`\U0001F600`) in `command` made doctor say "config is not valid JSON" about a TOML file. | **Fixed.** It now warns "could not read command; check it by hand". Test added. |

## Checked and fine

- **Legacy migration** (`migrate.ts`): same `"2"` done-marker as before, so upgraded users are not re-migrated. `OR IGNORE` plus "catalog last" makes a crashed run resumable. A row that `OR IGNORE` silently drops is detected.
- **Category move** (`moveRow`): one `IMMEDIATE` transaction over an attached database, and it checks that the delete removed exactly one row.
- **Map refresh by scope**: every write path passes the store it changed; `bind` refreshes the new project only.
- **CLI flag table**: every launch command the installers ever wrote (`hook … --context-eng-recall`, the legacy `postsession --harness … --context-eng-postsession`, `mcp [--project]`) still parses.
- **Marked-block parser**: stray start or end markers never delete user text (covered by property tests from phase 2).
- **Auto-bind race**: an explicit bind during a pending `roots/list` wins, and concurrent first calls share one attempt.

## Result

`npm run check` passes: 428 tests in 33 files, plus type-aware lint, prompt drift and plugin validation.
