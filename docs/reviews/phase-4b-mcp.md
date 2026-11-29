# Phase 4b review: MCP, fewer rules for agents

Scope: `src/mcp/**`, `test/mcp/**`, `test/invariants/mcp.test.ts`, the synced instructions block, `system_prompts/rules.md`, `.agent/SKILL.md` (and their synced copies).

## Result

| What | Before | After |
|---|---:|---:|
| `src/mcp/server.ts` | 394 lines | 369 lines |
| `src/mcp/bind-decision.ts` (new, pure) | – | 80 lines |
| `src/mcp/project-binder.ts` (new, I/O shell) | – | 95 lines |
| `...(x !== undefined ? { x } : {})` lines in `src/mcp` | 22 | 0 |
| Tool descriptions (all 9 tools) | 2,105 chars | 1,712 chars |
| Instructions block (`context-eng:start … end`) | 22 lines, 286 words | 22 lines, 261 words |
| Tests | 342 | 366 |

`npm run check` passes (typecheck, typecheck:test, lint, tests, check:prompts, validate:plugins).

`src/mcp` grew overall (394 → 544) because auto-bind is new behavior. `server.ts` itself shrank while gaining the scope default, the version read and the binder wiring.

## What changed for agents

| Before | Now |
|---|---|
| No project bound → `PROJECT_NOT_BOUND`, retry with `projectPath` | The server binds one itself: explicit `projectPath` / `memory_bind` → client's only `file://` MCP root → git top-level of its working directory. Never the home folder. |
| `memory_edit` needs `currentCategory` | Optional; `id` is enough |
| `memory_promote` / `demote` / `delete` need `category` | Optional; `id` or `line` is enough |
| `memory_create` needs `scope` | Defaults to `project` when bound; unbound → `PROJECT_NOT_BOUND` asking for `scope: "global"` or `projectPath` |

Every old parameter still works. No tool, parameter or error code was renamed.

## Tasks

| # | Task | Status |
|---|---|---|
| 1 | Auto-bind (explicit → roots → git, home refused, once per server) | Done. Pure `decideAutoBinding(facts) → root \| git \| none{reason}` in `bind-decision.ts`; `ProjectBinder` reads roots (2 s timeout, skipped when the client has no roots capability) and walks up for `.git` (no subprocess). State is `untried \| tried{attempt}`; concurrent first calls share one attempt. An explicit bind that lands while `roots/list` is in flight wins. |
| 2 | `category` / `currentCategory` optional | Done; `undefined` goes to the engine, which searches every category (project first). |
| 3 | `scope` default on `memory_create` | Done (`createScope` in `server.ts`). |
| 4 | Shorter tool descriptions | Done; no Jev batch internals left. |
| 5 | Remove the 22 conditional spreads | Done. Zod output goes straight to the engine (its input types already accept `\| undefined`); `memory_map` paths rely on `JSON.stringify` dropping `undefined`. |
| 6 | Version from `package.json` | Done via `packageRoot()` + `parseJsonObject`. |
| 7 | Evaluator required | Done: `createServer(engine, evaluator, options?)`, `runStdio(engine, evaluator)`. `main.ts` already passed one, so it is unchanged. |
| 8 | Shrink the instructions block | Done (see below). |
| 9 | Tests | Done: `test/mcp/bind-decision.test.ts` (pure, plus a property: never binds home), `test/mcp/defaults.test.ts` (in-process client/server: roots, git, home refused, explicit wins, `memory_bind` race, roots asked once, global calls skip auto-bind, id-only lookups, old params, scope default), one stdio e2e for git auto-bind. Promote/demote/delete now come from one `STAGING_TOOLS` table. |
| 10 | This review | Done. |
| 11 | `npm run check` + commit | Done. |

Instructions block changes: step 1 no longer asks for `projectPath`; step 3 says create saves to the project unless `scope: "global"`; the `memory_search` row says only `query` is required; the `memory_edit` row drops "Needs `currentCategory`"; the `memory_bind` row is for switching repositories or `PROJECT_NOT_BOUND`.

## Invariant 11

MCP server version equals `package.json` version: **enforced** by `test/invariants/mcp.test.ts` (reads the handshake through an in-process client). The hard-coded `"0.2.0"` is gone.

## Pitfalls

- A test that starts the MCP server without `--project` must set `cwd` outside any git repository, or auto-bind binds the repository the tests run in.
- A new tool that reads project memory must `await binder.prepare(projectPath, scope)` before touching the engine; pass `"global"` to skip auto-bind.
- Auto-bind is cached per server even when it found nothing; `roots/list_changed` is ignored.
- Keep engine input types as `field?: T | undefined`, or zod output stops passing straight through under `exactOptionalPropertyTypes`.
- After one `npm run sync:prompts`, editing the source copy again needs `node scripts/sync-prompts.mjs --from system_prompts/AGENTS.md` (every copy now differs from HEAD).
- The in-process test harness (`test/mcp/harness.ts`) uses a local-only evaluator stub, so tests never read `TYPESAFE_API_KEY` or the keychain.

## Choices to confirm

- The home folder is refused for an MCP root too, not only for the git top-level.
- The instructions no longer tell agents to pass `projectPath` on the first search. Explicit `projectPath` still wins when sent.
- Auto-bind reverses the older rule "the engine never substitutes its process working directory". The engine still never guesses; only the MCP server does, and only with the safety checks above. `docs/decisions.md` should record this in phase 6.

## Left for later

- `bind-decision.ts` has a local `unreachable()`; replace it with a shared `assertNever` if phase 5 adds one.
- Id-based tools still take no `projectPath` (unchanged); their unbound error still says "call memory_bind".
- The auto-bind reason goes to stderr only; `PROJECT_NOT_BOUND` messages are unchanged.
