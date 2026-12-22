# Bug-to-test map

Every bug fixed in git history, and the test that stops it from coming back. "Property" means a fast-check test over many random inputs.

## Bugs from git history (before the overhaul)

| Commit | Bug | Test |
|---|---|---|
| `68f0049`, `a1454e5`, `6c18307` | `npx context-eng` inside this repo started the local package; copies started copies and fork-bombed the Mac | `test/invariants/cli.test.ts` "never lets a run start at or past MAX_DEPTH, for any CONTEXT_ENG_DEPTH value" (property), "refuses the copy nested MAX_DEPTH deep…"; `test/regressions/cli.test.ts` "cli-entry keeps its node shebang…", "a durable install launches node + cli-entry.js directly, never through npx" (property); `test/cli/main.test.ts` "bin safety" |
| `5845290` | Windows fell back to npx; doctor reported `cmd /c` as a missing path | `test/regressions/hosts.test.ts` "init wraps npx and pnpm dlx in cmd /c…", "doctor unwraps cmd /c npx…", "doctor flags .cmd and .exe package runners…", "doctor checks drive-letter paths…" (all with `path.win32`) |
| `199e4d2` | An OpenCode entry with extra user settings counted as "different" | `test/regressions/hosts.test.ts` "an entry with extra user settings and the same launch is unchanged; a replace keeps those settings" |
| `07e1901` | doctor rejected `type: "remote"` OpenCode servers | `test/regressions/hosts.test.ts` "doctor accepts a remote context-eng server" |
| `696b055` | OpenCode `.json` files with comments failed to parse | `test/regressions/hosts.test.ts` "init reads comments in opencode.json…", "init uses an existing opencode.jsonc but never rewrites one with comments" |
| `0728ab2` | doctor and init used different OpenCode server lookups | `test/regressions/hosts.test.ts` "doctor and init agree on the OpenCode server for any config" (property, 150 runs) |
| `b72a31c` | `$&` and `$$` in template values were corrupted by `String.replace` | `test/regressions/hosts.test.ts` "fillTemplate inserts any value literally…" (property) |
| `031d00d` | The trailing space of the postsession wizard prompt was lost | `test/regressions/cli.test.ts` "every hook wizard question ends in a space before the answer" |
| `01462be` | OpenCode stopped seeing the instructions pointer after `AGENTS.md` was created | `test/regressions/hosts.test.ts` "doctor warns when the rules file OpenCode loads lost the context-eng instructions" |
| `77ef785` | An oversized single memory was dropped instead of shortened; the owner flag was lost with `2>/dev/null`; a shared `settings.json` caused duplicate recall | `test/invariants/cli.test.ts` "keeps every injected context at or under 1800 tokens, for any memories" (property), "shortens one oversized memory instead of dropping it" (property); `test/regressions/hosts.test.ts` "refuses a Claude recall install when the project's shared settings.json already has one", plus two owner-flag properties |
| `f292ae0` | Automatic recall was noisy and could hang on a locked keychain | `test/regressions/retrieval.test.ts` "caps the recall hook's keychain read at 500 ms and answers from local search" (fake timers), "automatic recall skips host commands, one-word replies and blank prompts" (property) |
| prompt-reframe review (2026-12-07) | Automatic recall searched memory when a Codex prompt started with a `[$skill](path)` link, e.g. `[$prompt-reframe](…) make search faster` | `test/invariants/cli.test.ts` "no prompt hook acts on a prompt that invokes a different skill, in any form, host or mode" (property; fails without the fix), "counterexample: automatic recall skipped `$skill`…" |
| review of 204b1bb (2026-12-07) | Automatic recall searched memory for a Codex prompt starting with `[skill](path)` (link without `$`) | `test/invariants/cli.test.ts` "no prompt hook acts on a prompt that invokes a different skill…" (property, bare-link form; fails without the fix), "counterexample: automatic recall still searched memory for the link without its `$`…" |
| `1743a4c`, `c8a5e9c` | The repo's PreToolUse validator scripts let chained commands through | `test/tooling/hook-scripts.test.ts` (`validate-bash.sh`, `validate-write.sh` suites) |
| `8c9244f` | The release script left a half-done release on Ctrl+C | **Not automated.** A test needs a fake npm registry and git remote. The guard is the `STAGE` state machine and `trap` in `scripts/release.sh`. |

## Bugs found and fixed during the overhaul

| Phase | Bug | Test |
|---|---|---|
| 1 | Search `limit` of `NaN` or `2.5` bypassed the 50-hit cap | `test/regressions/memory.test.ts` "rejects NaN and fractional limits instead of returning more than 50 hits"; `test/invariants/memory.test.ts` invariant 4 |
| 1 | The millisecond-to-second timestamp repair ran a full-table `UPDATE` on every open | `test/regressions/memory.test.ts` "runs once per database instead of on every open" |
| 1 | Labels containing commas were indexed differently from what the memory reported | `test/regressions/memory.test.ts` "labels containing commas" (3 tests) |
| 1 | Map files were written through `<file>.<pid>.tmp` (two writes could collide) and replaced a symlinked map with a plain file | `test/regressions/memory.test.ts` "map file writes" (2 tests) |
| 2 | With the home folder as the project (or a symlink to it), the global recall hook counted as its own duplicate (`7a63b1e`) | `test/regressions/hosts.test.ts` "reinstalling global recall from a symlinked home folder…" + 3 table cases |
| 2 | doctor treated any read error (`EACCES`) as "file missing" | `test/regressions/hosts.test.ts` "4c00dc1: doctor reports an unreadable config instead of treating it as missing"; `test/lib/fs.test.ts` |
| 4a | `upsertMarkedBlock` deleted user text after a stray start marker, and appended a duplicate block after a stray end marker | `test/invariants/hosts.test.ts` "is idempotent and never deletes the user's text, for any mix of stray markers" (property), "keeps the user's text around…" (2 cases) |
| 4a | Rewriting a Cursor rule added one blank line on every run | `test/cli/main.test.ts` "keeps a Cursor rule byte-identical when rewritten with the same block" |
| 4b | The MCP server reported a hard-coded version `"0.2.0"` | `test/invariants/mcp.test.ts` "the version in the MCP handshake equals package.json's version" |
| 6 | Auto-bind compared the client's MCP root with the home folder as strings, so a symlinked home could be bound | `test/mcp/bind-decision.test.ts` "refuses a root that reaches the home folder through a symlink" |
| 6 | `init --cursor-only --scope both` without `--project` wrote the global rule, then failed | `test/cli/main.test.ts` "…scope project or both requires --project" (parse-time refusal) |
| 6 | doctor called a TOML file "not valid JSON" when a `command` string used a TOML-only escape | `test/hosts/doctor.test.ts` "reads every TOML spelling of the Codex server…", "asks for a hand check when config.toml is not valid TOML…" |
| improve | Automatic recall created a project database for every folder the user prompted in | `test/hosts/recall-hook.test.ts` "does not create project storage for a folder with no memories" |
| improve | `init --recall` stopped at the first host that refused; later hosts were never set up | `test/cli/main.test.ts` "sets up the other hosts and exits 1 when one host refuses" |
| improve | A CRLF Cursor rule got a second frontmatter block | `test/cli/main.test.ts` "keeps a CRLF Cursor rule's own frontmatter…" |
| improve | Codex `config.toml` was read with line regexes: multi-line `args` and literal strings were missed, and an inline-table server got a duplicate table appended | `test/hosts/harness.test.ts` "treats a Codex server written in another TOML spelling as unchanged", "refuses to write a Codex config it cannot rewrite in place" |
| improve | Replacing the Codex server's launch dropped the rest of its table (`env` with `CONTEXT_ENG_HOME`, `startup_timeout_sec`, comments) | `test/hosts/harness.test.ts` "keeps env, timeouts and comments in the Codex server table…", "keeps the Codex server's env and timeout when replacing its launch" |
| 2026-12-22 | `memory_create` refused a valid memory with `NOT_ONE_SENTENCE` when it contained an abbreviation such as `e.g.` | `test/invariants/memory.test.ts` "saves and edits any text within the limit unchanged, whatever its punctuation" (property) |
| 2026-12-22 | Accepting a server replacement in `init` dropped the `env` and other settings of a Claude or Cursor server | `test/invariants/hosts.test.ts` "changes only the launch, and a rerun changes nothing, for any settings" (property) |
| 2026-12-22 | Parallel MCP calls for different projects saved to, or searched, the wrong project | `test/invariants/mcp.test.ts` "a tool call keeps its own project, whatever other calls do meanwhile" (property and 4 cases) |
| 2026-12-22 | Two apps starting together on a new memory folder: one server stopped with `database is locked` | `test/invariants/startup.test.ts` "opens a database another server is creating, for any lock and any short hold" (property) |
| 2026-12-22 | `doctor` called an app healthy while it started an older context-eng (updated under another Node version) or a source folder | `test/hosts/doctor.test.ts` "warns when an app starts an older version…", "warns when an app runs a source folder…" |
