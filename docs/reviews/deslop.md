# /deslop review

Range: `ce9ff17^..master` (the whole overhaul), `src/` and `scripts/`.

## Fixed

| File | Slop | Fix |
|---|---|---|
| `src/cli/commands.ts`, `src/cli/inspect-cli.ts`, `src/retrieval/typesafe.ts`, `src/hosts/recall-hook.ts` | Doc comments that started with `Rule B4:`, a pointer into `CLAUDE.md` that tells the reader nothing the sentence after it does not | Prefix removed; the sentence stays |
| `src/cli/init.ts` `existingDirectory` | `try { statSync } catch { if (!isMissingFile) throw }` | `statSync(path, { throwIfNoEntry: false })`; same behavior, no try block |
| `src/hosts/recall-hook.ts` `recallMemories` | `engine.projectPath ?? "unbound"` on an engine that is always bound there | `engine.layout.projectPath`, which states the assumption (it throws if ever unbound) |

## Looked at and kept

- **`parsed as unknown as SearchInput`** in `inspect-cli.ts`: the one double cast in `src`. It sits at a JSON boundary, and the comment next to it says `normalizeSearch` validates every field, as it does for library callers.
- **`try`/`catch` blocks in `doctor.ts`, `json-config.ts`, `secrets.ts`, `owned-files.ts`, `project-binder.ts`**: each turns an expected failure (broken config, locked keychain, missing roots support, rollback step) into a named state or finding. None swallows an error; lint now forbids comment-only catches.
- **`Invariant N:` comments** (`categories.ts`, `pointers.ts`, `recall-hook.ts`): they link the code to `docs/invariants.md`, so they stay.
- **Section dividers in `src/cli/init.ts`** (`// ── init ──…`): no other file uses them, but `init.ts` holds three flows and the dividers make them easy to find, which the overhaul brief asked for.

Summary: four rule-tag comment prefixes, one needless try block and one dead fallback removed; no behavior change, all tests pass.
