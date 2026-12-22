# Invariants

Assumptions the code relies on, and what holds each one in place. Status:

- **proven**: the type system makes the bad state impossible to write.
- **tested**: a property test (fast-check, many random inputs) or a focused test checks it.
- **counterexample found**: the overhaul found an input that broke it, fixed the code, and kept the input as a test.

All property tests live in `test/invariants/<area>.test.ts`.

## Memory (`test/invariants/memory.test.ts`)

| # | Invariant | Status | Test |
|---|---|---|---|
| 1 | A memory lives in exactly one category database. A move is atomic: a failed move leaves it in the source. | tested | "keeps every live memory in exactly one category database after any create/move/delete sequence", "leaves a memory in its source database when the move to another category fails" |
| 2 | Staging ⇔ `chat_id = 'staging'`. Only the built-in durable categories (instruction, decision, constraint, mistake) auto-promote. | tested | "stages a memory exactly when its category is not a built-in durable one, on create and on move" |
| 3 | The label table holds exactly the row's parsed label columns; FTS mirrors `memories`. | tested | "holds after create, in-place edit, and move for any label text (commas included)" |
| 4 | Search returns ≤ `limit` hits and ≤ 4,000 tokens; `limit` is an integer 1–50. | **counterexample found**: `NaN` and `2.5` slipped past the old `Math.min/Math.max` clamp, so the 50-hit cap did not hold. `normalizeSearch` now throws `INVALID_LIMIT`. | "respects both caps for every valid limit", "rejects every other limit with INVALID_LIMIT" |
| 5 | Project-scope and id-based calls on an unbound engine fail with `PROJECT_NOT_BOUND` and create no project folder. | proven + tested: `Binding = unbound \| bound{layout, store}`, so project storage cannot be reached without a layout | "refuses every project or id-based call and creates no project folder" |
| 6 | Category canonicalization is idempotent; one database file per canonical name. | tested | "canonicalizes any string idempotently, also through the display form", "stores every spelling of one canonical name in one catalog record and one database file" |
| 12 | Memory ids are unique across all category databases, so `locateById` finds any memory without a category. | tested | "finds any memory by id alone, in either scope and any category" |
| – | Any non-empty text of at most 800 estimated tokens can be saved, whatever its punctuation; longer text is refused and stores nothing. | **counterexample found** (2026-12-22): the one-sentence check took the period of an abbreviation for a sentence end and refused the memory (`NOT_ONE_SENTENCE`). Shrunk input: `A, i.e. a`. The check is gone; the agent judges "one statement", and Jev checks texts over 250 tokens. | "saves and edits any text within the limit unchanged, whatever its punctuation", "refuses a text exactly when it is over the limit, and stores nothing then" |
| – | Stored timestamps are seconds after a database opens (older builds wrote milliseconds). | tested | "repairs any mix of second and millisecond timestamps written by older builds" |

## Retrieval (`test/invariants/retrieval.test.ts`)

| # | Invariant | Status | Test |
|---|---|---|---|
| 7 | Jev sees ≤ 90 candidates, in batches ≤ 30; every score is in `[0, 1]`; the score count equals the candidate count, or search falls back to local. | tested | "Jev sees at most 90 candidates, in order, in batches of at most 30, and returns one score each", "any answer that is not a noul score in [0, 1] is a TypeSafeError, never a score", "a score count that does not match the candidates falls back to local search" |
| – | `TYPESAFE_API_KEY`, when set, is the key (trimmed) and the keychain is never read. | tested | "TYPESAFE_API_KEY, when set, is the key (trimmed) and the keychain is never read" |
| – | How a search was answered is one of `local \| evaluated \| fallback{reason}`. | proven: `RetrievalOutcome` union in `src/retrieval/retrieval.ts` | – |

## Hosts (`test/invariants/hosts.test.ts`)

| # | Invariant | Status | Test |
|---|---|---|---|
| 8 | Marked-block upsert is idempotent and keeps the text outside the markers. | **counterexample found** (phase 2), fixed in phase 4a: a lone start marker made the second run delete the user's text after it; an end marker before a start marker made every run append another block. | "holds with or without an existing block", "is idempotent and never deletes the user's text, for any mix of stray markers", "keeps the user's text around a lone start marker / an end marker before a start marker" |
| 9 | Installers only change files that carry their owner tag; a failed install rolls back. | tested | "invariant 9: installers only change their own files and roll back on failure" (9 installers, prompt-reframe included, × file states × failure points) |
| 10 | Config edits keep unrelated JSON and TOML keys. | tested | "upsertMcpJson keeps every other setting and server", "upsertOpencodeJson keeps every other setting and server in both config shapes", "upsertCodexServer keeps every other TOML table and key…", "mergeCommandHookConfig keeps every other setting, event and handler" |
| – | Replacing a Claude or Cursor server launch keeps every other setting on that server (`env`, timeouts), and a rerun changes nothing. | **counterexample found** (2026-12-22): `init` replaced the whole entry, so `env` and the statement-check off switch were lost. Shrunk input: `claude`, no settings, `env: {}`. | "changes only the launch, and a rerun changes nothing, for any settings" |
| – | Each host outcome is one of `not_installed \| not_selected \| failed \| kept \| unchanged \| written`. | proven: `HostOutcome` union, printed by a `switch` ending in `assertNever` | – |

## CLI and hooks (`test/invariants/cli.test.ts`)

| Invariant | Status | Test |
|---|---|---|
| No run starts at or past `MAX_DEPTH` nested copies, for any `CONTEXT_ENG_DEPTH` value. | tested | "never lets a run start at or past MAX_DEPTH…", "refuses the copy nested MAX_DEPTH deep…" |
| The context a recall hook injects is ≤ 1,800 tokens, for any memories; one oversized memory is shortened, not dropped. | tested | "keeps every injected context at or under 1800 tokens, for any memories", "shortens one oversized memory instead of dropping it" |
| Recall `off` skips every event without reading it; `/recall <q>` and `$recall <q>` are always a manual recall. | tested | "skips every event when recall is off…", "turns `/recall <query>` (Claude) and `$recall <query>` (Codex) into a manual recall in any mode" |
| No prompt hook acts on a prompt that invokes a different skill (`/x`, `$x`, `[$x](path)`, `[x](path)`), for any host, mode, skill name or text; each hook acts on its own skill in every form. | **counterexample found** (2026-12-07): automatic recall searched memory for Codex's `[$skill](path) …` link form, though it skipped `$skill`. Shrunk input: `codex`, skill `a`, link form, `automatic`. `worthAutomaticRecall` now skips every host command form (next row). Both hooks parse through `prompt-event.ts`, so the command rule has one copy. | "no prompt hook acts on a prompt that invokes a different skill…", "each prompt hook acts on its own skill's invocation…", "counterexample: automatic recall skipped `$skill`…" |
| Automatic recall skips Codex's skill link without its `$` (`[skill](path) …`), like every other skill invocation. | **counterexample found** (2026-12-07, review of 204b1bb): the generator only built `[$skill](path)`, so `[skill](path)` still reached memory search although `afterSkillCommand` accepts it. Shrunk input: `codex`, skill `a`, bare-link form, rest `!`, `automatic`. One `HOST_COMMAND` pattern in `recall-hook.ts` replaced three `startsWith` checks. | "no prompt hook acts on a prompt that invokes a different skill…" (bare-link form), "counterexample: automatic recall still searched memory for the link without its `$`…" |
| `afterSkillCommand` reads back exactly the trimmed text after `/skill` or `$skill`; prompt-enhance fires only when the prompt starts with its command as a whole word. | tested (with near-miss prefixes such as `/prompt-reframer`, a leading tab, an empty link) | "reads back exactly the trimmed text…", "never fires prompt-enhance unless…" |
| A prompt-enhance draft cannot close its `<context_eng_prompt_enhance>` block. | proven + tested: the draft is JSON with every `<` escaped, so the closing tag can only come from the fixed template | "keeps any draft inside its context block…" |
| Any two of `--recall`, `--postsession`, `--prompt-reframe` are refused together, in any order. | tested | "refuses any two setup flags together…" |
| A command only runs with flags it accepts. | proven + tested: `parseCommand` returns one `Command` union; `main.ts` switches over it with `assertNever` | `test/cli/commands.test.ts` |

## MCP (`test/invariants/mcp.test.ts`)

| # | Invariant | Status | Test |
|---|---|---|---|
| 11 | The MCP server reports `package.json`'s version. | **counterexample found**: the server hard-coded `"0.2.0"` and the release script had to rewrite it. It now reads `package.json`. | "the version in the MCP handshake equals package.json's version" |
| – | A new text is refused as `NOT_ONE_STATEMENT` only when it is 251 to 800 tokens, the check is on, and Jev answered no. Jev is asked in no other case; without its answer only the 800-token limit applies. | tested | "asks Jev only about long texts, and refuses only on its no, for any length, answer and setting" |
| – | A tool call reads and writes only its own project, whatever other calls do meanwhile. | proven + **counterexample found** (2026-12-22): calls shared one engine that could switch projects, so parallel creates and the search fallback used the wrong one. Shrunk input: creates in projects `[1, 0]`. `Engine.binding` is now `readonly`. | "puts every parallel memory in the project it named, for any mix of projects", "a create or edit waiting for Jev … lands in the project it started in", "a search waiting for Jev … answers from the project it started in" |
| – | Opening a database waits for another process that is creating it, instead of failing. | **counterexample found** (2026-12-22): SQLite's lock timeout does not cover the switch to WAL, so two apps starting together on a new memory folder could stop one server with `database is locked`. Shrunk input: `["catalog","IMMEDIATE",false,1]`. | "opens a database another server is creating, for any lock and any short hold" in `test/invariants/startup.test.ts` |
| – | Auto-bind never binds the home folder, and an explicit `projectPath` or `memory_bind` always wins. | tested | `test/mcp/bind-decision.test.ts`, `test/mcp/defaults.test.ts` |
