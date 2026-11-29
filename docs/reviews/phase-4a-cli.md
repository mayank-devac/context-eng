# Phase 4a review: CLI entry points

Scope: `src/cli/**`, `src/cli-entry.ts`, `src/hosts/recall-hook.ts`, their tests, `test/invariants/cli.test.ts`, `test/regressions/cli.test.ts`.

## Result

| File | Before (`ce9ff17`) | After |
|---|---:|---:|
| `cli/main.ts` | 706 | 81 (dispatch only) |
| `cli/commands.ts` | — | 236 (flag table, `Command` union, validation) |
| `cli/init.ts` | — | 266 (the three `init` flows and the hook wizard) |
| `cli/pointers.ts` | — | 120 (instructions block writers) |
| `hosts/recall-hook.ts` | 200 | 224 |
| `cli/spawn-guard.ts`, `cli-entry.ts` | 45 | 45 |
| **Total** | **951** | **972** (+2 %) |

Tests: 359 → 402 (on top of phase 2). `npm run check` passes.

This phase did not shrink the code. It turned one 706-line file into four files that each do one job, and it replaced about 140 lines of hand-written flag checks with a table plus explicit types (`Command`, `RecallPlan`, `RecallContext`). The extra lines are those type declarations.

## Plan items

| Item | Status |
|---|---|
| Command table: each command declares its flags; one validator; `Command` union with exhaustive dispatch | Done: `ACCEPTS` in `commands.ts`, `parseCommand()` → `Command`, `switch` in `main.ts` ending in `assertNever`. |
| Recall hook: pure decision + thin I/O shell | Done: `planRecall(event) → skip \| usage \| recall`, `recallContext(memories) → found \| empty` (budget fit without mutation), `recallMemories()` is the only I/O. |
| Pointer writers driven by `HOST_SPECS` | Done: `writeGlobalPointer` / `writePointers` read `HOST_SPECS[id].rules` (path, project path, frontmatter). The 16 per-host path and writer functions are gone. |
| `assertNever` in `lib/errors.ts` (phase 2 leftover) | Done; `harness.ts` and `doctor.ts` import it. |
| Errors swallowed in `durableMcpRuntime` / `confirmHarnessReplacement` (phase 2 leftover) | Fixed: init prints why it falls back to npx (`MCP launch uses npx: <reason>`), and a closed prompt says it kept the existing server. |

## Bug fixed

**Invariant 8 counterexample (found by phase 2).** `upsertMarkedBlock` took the first start marker and the first end marker in the file.
- A lone start marker in the user's text: the second run deleted the text after it.
- An end marker before a start marker: every run appended another block.

Now our block is the first end marker that closes a start marker, paired with the nearest start before it. Stray markers are skipped. Two property tests in `test/invariants/hosts.test.ts` cover any mix of stray markers; both cases fail against the old code.

**Cursor rule rewrite added a blank line on every run.** The frontmatter split kept the body's leading newline and added one more. Now a rewrite with the same block is byte-identical (test "keeps a Cursor rule byte-identical…").

## Behavior changes users could notice

- **Each command refuses flags it does not take**, with `"<command> does not accept --x. It accepts: …"`. Before, `mcp`, `doctor` and plain `init` silently ignored extra flags such as `--scope` or `--yes`. Every launch command that the installers and plugins write still parses (checked: `mcp`, `mcp --project`, `hook --harness … --mode … [--project] [--local] --context-eng-recall`, `postsession --harness … --context-eng-postsession`).
- Guidance messages kept: "Configure recall and postsession separately", "Hook configuration flags require init --recall or init --postsession", the `--cursor-only` and `--local` hints.
- Plain `init` prints one extra line when it falls back to npx, with the reason.

## Bug-to-test rows

| Commit | Test |
|---|---|
| `68f0049`, `a1454e5` spawn depth | `test/invariants/cli.test.ts` "never lets a run start at or past MAX_DEPTH, for any CONTEXT_ENG_DEPTH value" (property), "refuses the copy nested MAX_DEPTH deep…" |
| `68f0049`, `a1454e5` shebang, durable launch | `test/regressions/cli.test.ts` "cli-entry keeps its node shebang…", "a durable install launches node + cli-entry.js directly, never through npx" (property) |
| `031d00d` trailing space in the wizard prompt | `test/regressions/cli.test.ts` "every hook wizard question ends in a space…" |
| `77ef785` hook context budget, oversized memory | `test/invariants/cli.test.ts` "keeps every injected context at or under 1800 tokens, for any memories" (property), "shortens one oversized memory instead of dropping it" (property) |

## Pitfalls

- ESLint's `no-fallthrough` does not know `process.exit()` never returns: write `return process.exit(0)`.
- The recall hook's stderr line carries only the error *name*. A `JSON.parse` message can quote the user's prompt.
- Pointer files use a plain write, not `writeConfigAtomically`: the atomic writer creates new files as `0600`, which is right for configs but not for shared instruction files.

## Left for later

- `RECALL_HARNESSES` in `recall-hook.ts` still lists `claude`, `codex` by name; it is the public `--harness` value list, and `init` reads `HOST_SPECS[id].memory.kind` to decide what to install.
- Plain `init` still names `claude` and `opencode` as the hosts that get global instructions after their MCP server is registered (and Codex before). A spec field would hide that rule; a named list keeps it visible.
