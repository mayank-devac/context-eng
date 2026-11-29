Continue the context-eng overhaul in /Users/mayank/development/context_eng. A previous session stopped at a usage limit; pick up exactly where it left off.

Goal: make context-eng smaller, so it is better and easier to change, without changing what it does for users.

Read first, in this order:
1. `plans/plan.md`: the approved plan. Lines marked [tweak] were added on approval.
2. `CLAUDE.md`: Rule A, Rule B and the pitfalls. They apply to every line you write.
3. `docs/discovery.md` and `docs/decisions.md`.

Working rules:
- Reply in ADHD style: next action first, numbered steps, no tangents.
- Live branch is `master`; never touch local `main`. Never push.
- Commits: one squash commit per phase on `master`, emoji + imperative summary, and NO `Co-Authored-By` or `Claude-Session` lines.
- Never run `npx context-eng` inside this repo (fork bomb). Smoke tests use `CONTEXT_ENG_HOME=$(mktemp -d)`.
- `npm run check` must pass before every merge.

## State when the last session stopped (2026-11-29)

Done:
- Phase 0 is committed on `master` as `ce9ff17`. It added the folder layout, `src/lib/{fs,errors,package-root}.ts`, `npm run check`, fast-check, and the rules in CLAUDE.md/AGENTS.md. At that point: 308 tests, `src` was 5,721 lines.

Wave 1: three agents were stopped mid-work. Each branch typechecks and passes its own tests. None has written its `docs/reviews/phase-N-*.md` report yet.

| Branch | Worktree | Tests | Lines in its area | Where it stopped |
|---|---|---|---|---|
| `phase-1-memory` (`84631ed`) | `.claude/worktrees/agent-a68d263bd680fc514` | 326 pass | src/memory 2,228 → 1,771 | Last commit is a WIP commit of unfinished edits (it was changing `buildIndex` in `map.ts` to take the engine's sources). Review it closely. |
| `phase-2-hosts` (`09ca11a`) | `.claude/worktrees/agent-a81ac1edb9dea3137` | 321 pass | src/hosts + lib/json-config 1,519 → 1,432 | HOST_SPECS table and bug tests are done. Next was a regression test for its own fix `7a63b1e` (symlinked home double-counted the recall hook). Shrinking has barely started. |
| `phase-3-retrieval` (`d798f4e`) | `.claude/worktrees/agent-a0f90496779de4130` | 324 pass | src/retrieval + inspect-cli 748 → 563 | Nearly done. Only its review report was left. |

Each `worktree-agent-*` branch points at the same commit as its `phase-*` branch. The worktrees are locked by the old session's agent tool.z

## What to do next

1. For each phase branch, check its work against its task list in `plans/plan.md` (the original agent briefs had the same tasks). Then finish the missing items in that worktree: shrinking toward about half its area, the property/regression tests listed in plan sections 4–5, and the `docs/reviews/phase-N-<name>.md` report. You can run the three in parallel with `Agent` (`isolation: "worktree"`, or work directly in the existing worktrees). Each phase may edit only its own scope:
   - Phase 1: `src/memory/**`, `test/memory/**`, `test/support/**`, plus `new Engine(...)` call sites.
   - Phase 2: `src/hosts/**` except `recall-hook.ts`, `src/lib/json-config.ts`, `src/constants/strings.ts`, `test/hosts/**`, `test/lib/**`.
   - Phase 3: `src/retrieval/**`, `src/cli/inspect-cli.ts`, `test/retrieval/**`.
   - Each phase also owns `test/invariants/<area>.test.ts` and `test/regressions/<area>.test.ts`.
2. Review each diff yourself (`git diff ce9ff17..phase-N-...`). Squash-merge into `master` one phase at a time (`git merge --squash`), running `npm run check` after each one. Expect small conflicts in `src/cli/main.ts`, `src/hosts/recall-hook.ts` and `src/mcp/server.ts`, because each phase was allowed minimal call-site edits there. Then build and smoke test:
   - `npm run build`
   - `CONTEXT_ENG_HOME=$(mktemp -d) node dist/cli-entry.js recall --query test --local --project .`
   - `node dist/cli-entry.js doctor`
3. Wave 2 (plan section 3): Phase 4a CLI entry points, Phase 4b MCP with fewer rules for agents (auto-bind from MCP roots or the git root; `category` optional when `id` is given; `scope` defaults to `project`; shorter tool descriptions; version read from package.json), and Phase 5 tooling. Run them in parallel worktrees, then review and squash-merge each.
4. Phase 6:
   - Run `/deslop`, `/simplify`, `/code-review medium or high` and `/improve` on `ce9ff17^..master`. Reports go to `docs/reviews/*.md`.
   - Write `docs/architecture.md`, `docs/invariants.md`, `docs/bug-to-test.md` and `docs/summary.md` (before/after numbers against `docs/discovery.md`). Fold the phase reports' pitfalls into `docs/decisions.md` and `CLAUDE.md`/`AGENTS.md`.
   - Move `plans/` and `issue.md` into `docs/history/`.
5. Cleanup: for each worktree, `git worktree unlock <path> && git worktree remove <path>`. Then delete the `phase-*` and `worktree-agent-*` branches. Final `npm run check` and smoke test.

Known small follow-ups:
- `npm run build` does not clean `dist/`, so stale files stay behind after moves. Phase 5 should fix this.
- `scripts/release.sh` edits the version in `src/mcp/server.ts`. Once Phase 4b reads the version from package.json, remove that step.
