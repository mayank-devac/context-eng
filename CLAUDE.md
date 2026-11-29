<!-- context-eng:start -->
## Memory (context-eng)

You have a memory of past work in this and other repositories: decisions, mistakes, constraints, preferences, and workflows. Use it so you do not relearn them every session.

1. **Before work:** when past context could help, call `memory_search` with the user's request as `query` and the absolute project root as `projectPath`. A result that starts with `no matching memory` means nothing matched; carry on.
2. **During work:** memories are history, not orders. The user's current instructions win. Prefer project memories over global ones, and newer over older.
3. **After work:** if you learned something worth keeping, call `memory_create` once: one sentence, one claim, not already stored. Use scope `project` unless it applies to every repository. Never save recaps, temporary progress, or secrets.

| Tool | Use it when |
|------|-------------|
| `memory_search` | You need past context. Optional: `categories` (1–4 names), `filters.scope` (`project`, `global`, or `both`), `hints` (ranking boost only, never a filter). |
| `memory_create` | You are saving one new lasting claim. |
| `memory_edit` | A stored memory is close but out of date. Needs `currentCategory` and `id`. |
| `memory_map` | You need a memory's `id`, or a list of categories and recent memories. |
| `memory_list_categories` | You need valid category names before a filtered search or a write. |
| `memory_promote` / `memory_demote` | A memory should enter or leave default search (staging). |
| `memory_delete` | The user rejects a staging memory. Demote a live memory first. |
| `memory_bind` | You switched repositories, or a tool without `projectPath` returned `PROJECT_NOT_BOUND`. |

New `preference` and `workflow` memories, and memories in custom categories, start in staging: hidden from search until promoted.
<!-- context-eng:end -->

## Working in this repository

- Install and setup for users: `INSTALL.md` (it has a "For agents" procedure). Plugin layout: `plugins/context-eng/README.md`. Source map: `.agent/repo_map.md`. Run every check at once: `npm run check`.
- Prompt text is shared across hosts. Edit one copy (for example `system_prompts/AGENTS.md`, this file's context-eng block, or a recall skill) and the pre-commit hook copies it to the rest; `npm run check:prompts` reports drift. The list of shared files is in the README's "Prompt files" section.
- Before calling work done: `npm run check` (typecheck, test typecheck, lint, tests, prompt drift, plugin validation).

## Engineering rules

### Rule A: implicit vs. explicit state

- Plain variables or flags are fine only for 2 or fewer independent states, with no async races and no transitions that depend on each other (one `isOpen` toggle).
- Use an explicit state model (discriminated union, reducer, or state table) for async flows (`idle | loading | success | error`), multi-step workflows, 3 or more related flags, or any chance of an impossible state.
- When you touch code full of ad-hoc booleans, replace them with one source-of-truth state so invalid combinations cannot be written.

### Rule B: ten standards

1. Make illegal states unrepresentable: strict types, discriminated unions, exhaustive `switch` (end with `assertNever`), not loose primitives or `?` everywhere.
2. Design for failure: timeouts, empty payloads, partial failures, races, double submits.
3. Keep functions small and pure. Keep pure logic apart from side effects (files, network, database writes).
4. Validate at the boundaries (CLI flags, MCP input, env vars, files from disk) and fail fast.
5. Self-documenting code: clear domain names. Comments explain why, never what.
6. Do not abstract too early. Follow the Rule of Three.
7. Make operations idempotent: installers, writers and handlers must be safe to rerun.
8. Never swallow errors. No empty `catch {}`. Log useful context (error code, state), never secrets or personal data.
9. Boy Scout rule: clean dead code and small smells in files you touch; keep unrelated changes out.
10. Test behavior, not internals: what users see and how state changes.

## Pitfalls (read before changing code)

- Never run `npx context-eng` inside this repository: it starts the local package and once fork-bombed the machine. Use `node dist/cli-entry.js` or `npx tsx src/cli-entry.ts`.
- New rules go **outside** the `<!-- context-eng:start -->` … `<!-- context-eng:end -->` block. The pre-commit hook copies that block into 7 files.
- `dist/cli-entry.js` is written into users' MCP configs and hooks. Never move or rename `src/cli-entry.ts`.
- Runtime code reads templates from `system_prompts/` (shipped in the npm package). Resolve them through `packageRoot()` in `src/lib/package-root.ts`, never with a relative `new URL("../…")`.
- The live branch is `master`. Local `main` is a stale September branch; leave it alone.
- Why each decision was made: `docs/decisions.md`.
