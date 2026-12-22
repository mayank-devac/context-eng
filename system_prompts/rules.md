# Memory tool rules

The full contract for the context-eng MCP tools. Agents load a short version every session (the block between the `context-eng:start` and `context-eng:end` markers); this file has the details. When this file and the source code disagree, the source wins (`src/memory/engine.ts`, `src/mcp/server.ts`).

## Lifecycle

```text
read:   bind (if needed) → search → use hits as context
write:  create → (staging?) promote → edit when stale → demote → delete (staging only)
```

## How an agent should use the tools

1. **Bind a project (usually automatic).** In order: `projectPath` on a call or `memory_bind`; MCP start with `--project`; otherwise, before the first call that reads project memory, the server binds the client's only `file://` MCP root, else the git top-level of its working directory. It never auto-binds the home folder, tries once per server, and never replaces an explicit bind. With no project, `global` operations work and `project`/`both` operations return `PROJECT_NOT_BOUND`; retry that call with `projectPath`.
2. **Search first.** Call `memory_search` with the user's request as `query`. Use the returned text as context.
3. **Handle no hits.** A reply that starts with `no matching memory.` means nothing matched. Continue without stored context.
4. **Write rarely.** Save only a lasting claim: one statement, in the right scope and category.

**Hook-supplied recall.** When the prompt already contains a `<context_eng_recall>` block from the host hook, search has already run (an `empty` or `error` result counts too). Use it without calling `memory_search` again unless the task needs more. Automatic recall stays quiet and lets the task continue; explicit `/recall` shows the memories, usage, empty result, or error, then waits.

**Memory is history.** Current user instructions always win over stored memory.

**Categories and ids.** Do not invent category names: call `memory_list_categories` or `memory_map`. A named search only accepts categories that already exist in that scope. To get an id, call `memory_map`: `lines_ids[i]` is the id for `lines[i]`, and for staging rows `lines_categories[i]` is the category.

**Return shapes.** Search returns memory text with each hit's last-updated date, category, and project. Write tools return JSON. Engine errors return `{ "error": "<CODE>", "message": "..." }`, except `memory_search`, which returns the message string.

## Tools


| Tool             | Role                                                                                                                                                                                   |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `memory_bind`    | Switch the active project, or bind one when auto-bind found none. Creates `~/.context/projects/<key>/` if missing. Does not write `AGENTS.md`.                                       |
| `memory_map`     | JSON index for `global`, `project`, or `both` (default). `lines_ids` align with `lines`. Staging also aligns `lines_categories`. A project map needs `projectPath` or a bound project. |
| `memory_search`  | Retrieve relevant memory text with staleness and provenance metadata.                                                                                                                  |
| `memory_create`  | Insert one claim. Missing custom categories are created.                                                                                                                               |
| `memory_edit`    | Patch by id. Moving category auto-promotes or demotes.                                                                                                                                 |
| `memory_promote` | Staging → searchable.                                                                                                                                                                  |
| `memory_demote`  | Searchable → staging.                                                                                                                                                                  |
| `memory_delete`  | Delete **staging** rows only.                                                                                                                                                          |




## Bind vs scope

`projectPath` chooses **which project's files** to open. `filters.scope` chooses **which of those catalogs** to read after bind.


|        | `projectPath` / bind                     | `filters.scope`                              |
| ------ | ---------------------------------------- | -------------------------------------------- |
| Values | existing directory, or `.`               | `both` (default), `global`, `project`        |
| Effect | sets `layout.projectPath` / `projectKey` | which catalogs search reads                  |
| Writes | later `scope=project` create goes here   | create `scope` defaults to `project`         |


Bind requires an existing directory. Same key: no remount. Different key: close project DBs, open the new layout, refresh maps.

`filters.scope = global` is valid before project binding and never triggers auto-bind. `project` or `both` requires a bound project. The engine never guesses one; only the MCP server auto-binds (see step 1).

When no project is bound (auto-bind found none), default `memory_map` and `memory_list_categories` return their global portions only; explicit project scope returns `PROJECT_NOT_BOUND`. Id-based edit/promote/demote/delete tools do not accept `projectPath`, so their unbound error instructs the caller to use `memory_bind` first.

## Map

`memory_map` takes an optional `scope` of `global`, `project`, or `both`. Omitted scope defaults to `both`. The `maps` object includes only the scopes returned.

Each collection lists promoted rows only, newest `created_at` first, at most 12. `lines_ids[i]` is the id of `lines[i]`.

`staging.lines`, `staging.lines_ids`, and `staging.lines_categories` share that same index. Those rows are the newest staging notes by `created_at`, at most 12, not every staging note. `staging.searched` is false. `lines_ids[i]` alone is enough for edit, promote, demote, or delete.

`map.md` is the text index and has no ids.

`scope: "global"` works with no project bound. An omitted map scope returns every available portion, which is global-only while unbound. Explicit project scope needs `projectPath` on the call or an already bound project; otherwise it returns `PROJECT_NOT_BOUND`.

## Categories

Built-in names: `instruction`, `mistake`, `preference`, `decision`, `constraint`, `workflow`.

Auto-promote on create (leave staging immediately): `instruction`, `decision`, `constraint`, `mistake`.

Stay in staging on create: `preference`, `workflow`, and every custom category.

Names: 1–64 characters after NFKC trim, no control characters. Canonical form is lowercased. Search category lists must be unique after that lowercase.

A category exists **per scope**. `decision` in project does not create a global `decision`. Named search that cannot find the name in any selected scope → `INVALID_CATEGORY` / `unknown category: <name>`.

Create and category-changing edit may register a missing custom category. If a new name has at least 80% character similarity to a built-in or same-scope registered category after separators are removed, the first call returns `NEAR_CATEGORY` without writing. Separator-only variants such as `batch-probe` and `batch_probe` also trigger it. Use the suggested existing category, or retry the same tool with `confirmNewCategory: true` to explicitly create the new one. Search and locate may not register categories. Delete of the last row does **not** unregister the category; the catalog can keep a count-0 entry.

## Search

Omit `categories` → every category in the selected scopes. That is the only “search all”.

When `categories` is sent: 1–4 unique names. `[]` is invalid (`-32602`, min 1). Five or more is invalid (`-32602`, max 4). Duplicates after normalize → `INVALID_CATEGORIES`.

Default filters:

- `scope`: `both`
- staging excluded unless `includeStaging: true`
- `active = 1` only
- `sort.by`: `relevance`, `sort.order`: `desc`
- `limit`: 50, hard cap 50

Other filters: `minImportance` 0–1, `subject` ≤64 chars, `topics` / `tags` / `links` up to 10 values each (each ≤64), match `any` (default) or `all`. Time: `field` `created`|`updated`, preset `this_week`|`this_month`, or `from`/`to` ISO-8601 — not preset plus from/to.

Optional `hints.topics`, `hints.tags`, and `hints.links` contain 1–10 unique exact label values. `hints.categories` contains 1–4 unique category boosts. Hints influence candidate order and may change which rows reach the 90-candidate Jev boundary, but never hard-filter eligibility. There is no `hints.terms` field.

```text
eligible rows
  rows ≤60 AND tokens ≤12000 → every eligible row to Jev
  otherwise → FTS + exact hint labels + one typo retry when FTS is empty
              + project/category/importance/freshness fill up to 90
  >90 candidates → first 90 ordered candidates to Jev
Jev missing, timeout, or fail → local FTS + exact hint-label fallback
keep Noul > 0.5
then cap 50 hits / 4000 tokens
zero kept → "no matching memory. after work, memory_create if something happened and you need to save it for later."
hits kept and candidates > 90 → append "Memory is too large to evaluate."
```

Successful search text starts with a concise `retrieval: small|large` mode/count line, followed by memory blocks and any final status message.

Jev answers **Noul** (0–1 yes-probability), not a nuance score. Gate is strict: keep only `noul > 0.5`.

## Write

Content: one statement; its reason or an example may follow. If two parts could change separately, save two memories. Over ~250 tokens, Jev also checks this when it is available; a no → `NOT_ONE_STATEMENT`. Whitespace collapsed. Empty → `EMPTY_CONTENT`. Over ~800 tokens (600 words) → `TOO_LONG`.

Labels: `subject` one value; `topics` / `tags` / `links` ≤10, each ≤64. `importance` 0–1, default 0.5.

Create `scope` is `global` or `project` (not `both`). Omitted, it is `project` when a project is bound; with none bound the call returns `PROJECT_NOT_BOUND` and asks for `scope: "global"` or `projectPath`.

Edit can move to another category in the same scope. Destination auto-promote set → promoted; otherwise staging.

Edit locates by `id`; promote, demote, and delete locate by `id`, the exact `line` text, or both. The lookup covers every category, project before global. `category` (`currentCategory` on edit) is optional and narrows it to one category. If both id and line are sent and they are not the same note → `LINE_ID_MISMATCH`. If the line matches more than one note → `AMBIGUOUS_LINE`. Missing → `NOT_FOUND`.

Delete requires `chat_id === staging`. Promoted → `NOT_STAGING` (“use memory_demote first”).

## Error codes


| Code                   | When                                                                                                              |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `INVALID_PROJECT_PATH` | bind path is not an existing directory                                                                            |
| `PROJECT_NOT_BOUND`    | project access with no project bound. Retry with `projectPath` (create: or `scope: "global"`); `memory_bind` for id-based tools |
| `INVALID_SCOPE`        | create scope not `global`/`project`; search filter scope not `both`/`global`/`project`                            |
| `INVALID_CATEGORY`     | bad name, or named search/locate cannot find it in selected scopes                                                |
| `INVALID_CATEGORIES`   | provided list not 1–4, or not unique after normalize                                                              |
| `NEAR_CATEGORY`        | create or category-changing edit needs `confirmNewCategory: true` before making a near-duplicate category         |
| `INVALID_FILTER`       | subject/labels too long or too many; match not `any`/`all`                                                        |
| `INVALID_TIME`         | bad field/preset, preset mixed with from/to, from after to, not ISO-8601                                          |
| `INVALID_SORT`         | `by` or `order` not in the allowed set                                                                            |
| `INVALID_IMPORTANCE`   | not a number in 0–1                                                                                               |
| `EMPTY_CONTENT`        | content empty after trim                                                                                          |
| `TOO_LONG`             | content over 800 tokens                                                                                           |
| `NOT_ONE_STATEMENT`    | a text over 250 tokens reads as several statements; save each as its own memory, or shorten it                    |
| `PROJECT_CHANGED`      | the bound project changed while a long text was being checked; nothing was saved, so retry                        |
| `NOT_FOUND`            | id or line missing (in that category, when one is given)                                                          |
| `AMBIGUOUS_LINE`       | line text matches more than one memory                                                                            |
| `LINE_ID_MISMATCH`     | id and line were both sent and are not the same memory                                                            |
| `NOT_STAGING`          | delete on a promoted row                                                                                          |


MCP schema can reject before the engine (`-32602`), e.g. empty or 5-item `categories`, or an unknown `memory_map` scope.
