# Architecture

`context-eng` stores one-statement memories in SQLite (one database per category, FTS5 search) and serves them to coding agents over MCP, a CLI, and prompt hooks. An optional TypeSafe "Jev" call scores search candidates; local FTS search is the fallback.

## Where to look first

| You want to change… | Start in |
|---|---|
| A CLI flag or command | `src/cli/commands.ts` (flag table `ACCEPTS`, `Command` union) |
| What `init` writes or prints | `src/cli/init.ts` |
| A fact about one host (config path, rules file, hook folder) | `src/hosts/specs.ts` (`HOST_SPECS`) |
| How a host's MCP config is read or written | `src/hosts/harness.ts` (one reader and one writer per format) |
| What `doctor` checks | `src/hosts/doctor.ts` |
| Recall before each prompt | `src/hosts/recall-hook.ts` |
| The manual prompt-enhance hook (`/prompt-reframe`) | `src/hosts/prompt-enhance.ts` (runtime), `installPromptReframe` in `src/hosts/hook-install.ts` |
| An MCP tool, its schema or description | `src/mcp/server.ts` |
| How the MCP server picks a project | `src/mcp/bind-decision.ts` (pure), `src/mcp/project-binder.ts` (I/O) |
| Create / edit / move / delete memories | `src/memory/engine.ts` |
| Search ranking and filters | `src/memory/search.ts` |
| The SQLite schema | `src/memory/db.ts` |
| Jev scoring and the local fallback | `src/retrieval/retrieval.ts`, `src/retrieval/typesafe.ts` |
| A limit (max hits, tokens, Jev batch size) | `src/constants/limits.ts` |
| Prompt text agents read | `system_prompts/` (shared copies are synced; see README "Prompt files") |

## How a request flows

```text
host (Claude Code, Codex, Cursor, OpenCode)
  │
  ├─ MCP stdio ──► dist/cli-entry.js mcp ──► cli/main.ts ──► mcp/server.ts ──┐
  ├─ prompt hook ─► dist/cli-entry.js hook ─► cli/main.ts ──► hosts/recall-hook.ts
  └─ user shell ──► context-eng init | recall | doctor ──► cli/main.ts ──► cli/init.ts, hosts/*
                                                                             │
                        retrieval/retrieval.ts (Jev gate or local fallback) ◄┘
                                     │
                              memory/engine.ts ──► memory/search.ts, memory/db.ts (SQLite + FTS5)
```

`src/cli-entry.ts` is the only executable. It checks the copy limit (`cli/spawn-guard.ts`) before loading anything else. Its built path, `dist/cli-entry.js`, is written into users' configs, so it never moves.

## Folders

### `src/cli/`: command line
- `commands.ts`: `parseCommand(argv)` turns the command line into one validated `Command` union. `ACCEPTS` lists the flags each command form takes; anything else is refused before work starts.
- `main.ts`: an exhaustive `switch` over `Command`. No flag checks live here.
- `init.ts`: the three `init` flows (setup, `--recall`/`--postsession`/`--prompt-reframe` hooks, the interactive hook wizard).
- `pointers.ts`: writes the marked instructions block into each host's rules file, using `HOST_SPECS[id].rules`.
- `spawn-guard.ts`: stops copies that start copies (`CONTEXT_ENG_DEPTH`).
- `inspect-cli.ts`: the developer-only `npm run inspect:search`.

### `src/mcp/`: MCP server
- `server.ts`: the nine `memory_*` tools (zod schemas, short descriptions). Every tool works on the engine that `binder.engineFor(...)` returns for that call.
- `bind-decision.ts`: pure `decideAutoBinding(facts) → root | git | none{reason}`.
- `project-binder.ts`: gathers those facts once per server (MCP roots, the git top-level) and picks the engine each call uses: one `Engine` per project, kept open until the server closes. An explicit `projectPath` or `memory_bind` always wins; the home folder is never bound.

### `src/memory/`: storage and search
- `engine.ts`: the `Engine` class. Its project is fixed when it opens and is one union, `unbound | bound{layout, store}`.
- `search.ts`: input validation (`normalizeSearch`), candidate selection (FTS, hint labels, typo retry, fill), sorting and budgets.
- `db.ts`: schema, row helpers, and the once-per-database millisecond→second repair (`PRAGMA user_version`).
- `migrate.ts`: copies the v1 single-file database into per-category databases, once; idempotent.
- `map.ts`: the `map.md` / `map.json` summaries, written atomically.
- `categories.ts`, `paths.ts`, `text.ts`, `tokens.ts`: category names, folder layout, text helpers, token estimate.

### `src/retrieval/`: relevance
- `retrieval.ts`: `RetrievalOutcome = local | evaluated | fallback{reason}`, shared by MCP search, CLI recall, the recall hook and `inspect`.
- `typesafe.ts`: the Jev HTTP client (batches of 30, at most 90 candidates, validated scores) and `loadTypeSafeEvaluator()`.
- `statement.ts`: asks Jev whether a new text of 251 to 800 tokens is one statement. Only a clear no refuses the write.
- `secrets.ts`: the OS keychain (optional timeout) and the hidden key prompt.
- `inspect.ts`: the step-by-step report behind `inspect:search`.

### `src/hosts/`: installers and checks
- `specs.ts`: `HOST_SPECS`, every per-host fact, plus host detection and OpenCode path rules.
- `harness.ts`: registers the MCP server in each host config; `HostOutcome` union with an exhaustive formatter.
- `doctor.ts`: read-only checks that reuse `harness.ts`'s readers.
- `owned-files.ts`: the one installer for skills and commands: owner tags, rollback, conflict reporting.
- `hook-install.ts`, `postsession.ts`, `opencode.ts`: prompt hooks with their skills (recall, prompt-reframe: one `installPromptHook` driven by a `PromptHookSpec`), postsession skills, OpenCode commands, all on top of `owned-files.ts`.
- `host-menu.ts`: the terminal checkbox menu.
- `recall-hook.ts`: pure `planRecall` and `recallContext` (token budget), plus a thin I/O shell.
- `prompt-enhance.ts`: pure `planPromptEnhance` (`skip | usage | enhance`) and the hook's I/O shell; loads no storage code.
- `prompt-event.ts`: what both prompt hooks share: reading stdin (1 MiB cap), `parsePromptEvent`, and `afterSkillCommand` (`/skill`, `$skill`, `[$skill](path)`).

### `src/lib/` and `src/constants/`
- `lib/fs.ts` (`readOptional`: only `ENOENT` is "missing"; `writeConfigAtomically`), `lib/errors.ts` (`errorMessage`, `assertNever`), `lib/json-config.ts` (JSON/JSONC object parsing), `lib/package-root.ts` (`packageRoot()`, `promptPath()` for `system_prompts/`).
- `constants/limits.ts`: every size, count, threshold and timeout.
- `constants/strings.ts`: environment variable names, markers, owner tags and the package name that several folders share.

## Explicit state models

| Union | Where | States |
|---|---|---|
| `Binding` | `memory/engine.ts` | `unbound`, `bound{layout, store}` |
| `RetrievalOutcome` | `retrieval/retrieval.ts` | `local`, `evaluated`, `fallback{reason}` |
| `Command` | `cli/commands.ts` | one member per command form |
| `RecallPlan`, `RecallContext` | `hosts/recall-hook.ts` | `skip`, `usage`, `recall` / `usage`, `found`, `empty`, `error` |
| `EnhancePlan` | `hosts/prompt-enhance.ts` | `skip`, `usage`, `enhance{draft}` |
| `HookSetup` | `cli/commands.ts` | `recall{mode}`, `postsession{enabled}`, `prompt-reframe{enabled}` |
| `HostOutcome` | `hosts/harness.ts` | `not_installed`, `not_selected`, `failed`, `kept`, `unchanged`, `written` |
| `FileSnapshot`, `OpencodeConfig` | `hosts/owned-files.ts`, `hosts/doctor.ts` | `missing`/`file`/`symlink`, `absent`/`broken`/`found` |
| `AutoBinding`, `AutoBindState` | `mcp/bind-decision.ts`, `mcp/project-binder.ts` | `root`, `git`, `none{reason}` / `untried`, `tried` |

## Tests

`test/` mirrors `src/`, plus:
- `test/invariants/<area>.test.ts`: fast-check properties for each invariant in [invariants.md](invariants.md).
- `test/regressions/<area>.test.ts`: one test per fixed bug; see [bug-to-test.md](bug-to-test.md).
- `test/support/`, `test/mcp/harness.ts`, `test/retrieval/fixtures.ts`: shared setup.

Run everything with `npm run check`.
