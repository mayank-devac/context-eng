# Phase 2 review: host integration

Scope: `src/hosts/**` (not `recall-hook.ts`), `src/lib/json-config.ts`, `src/constants/strings.ts` and their tests.
Users see no change: every output string, flag, path and error message is the same, and tests pin them.

## What changed

1. **One table.** `HOST_SPECS` in `specs.ts` holds every per-host fact. Other code switches on `mcp.format` or `memory.kind`, never on a host name.
2. **One installer.** `installOwnedFiles` (in `owned-files.ts`) writes recall skills, postsession skills and OpenCode commands, with owner tags and rollback. `ScopeOptions` replaces three copies of the scope, home, project and `fileOps` options.
3. **One parser per format.** Doctor reads configs with init's readers (`mcpServerEntry`, `opencodeServerEntry`, `codexServerLines`). It also uses the same npx check (`usesPackageRunner`, `unwrapCmd`).
4. **Explicit states.** `HostOutcome.status` is a union, printed by a `switch` that ends in `assertNever`. `FileSnapshot` and `OpencodeConfig` (`absent | broken | found`) are discriminated unions. Doctor's format `switch` now ends in `assertNever` too.
5. **Dead plumbing removed:** the unused `exists` option on `detectHosts`, the unused `io` option on `promptHarnessChoice`, the exported-but-unused `HostSpec` and `OpencodeCommandName` types, and OpenCode's "read but no entry" state, which meant the same thing as "absent".
6. **Shorter files.** The checkbox menu moved from `harness.ts` to `host-menu.ts`.

## Line counts

| File | Phase 0 (`ce9ff17`) | Start of this pass (`09ca11a`) | Now |
|---|---:|---:|---:|
| `harness.ts` | 497 | 335 | 246 |
| `host-menu.ts` | (in harness) | (in harness) | 78 |
| `doctor.ts` | 231 | 240 | 184 |
| `hook-install.ts` | 322 | 180 | 159 |
| `specs.ts` | — | 184 | 136 |
| `owned-files.ts` | — | 127 | 127 |
| `opencode.ts` | 87 | 50 | 39 |
| `postsession.ts` | 92 | 63 | 55 |
| `lib/json-config.ts` | 90 | 53 | 53 |
| `constants/strings.ts` | 4 | 13 | 13 |
| **Total** | **1,323** | **1,245** | **1,090** |

The ~800 target was not reached. Of the 1,090 lines, about 290 are comments, blank lines and imports. What is left is behavior that tests pin: three config formats, the rollback, the OpenCode rules fallback and the terminal menu. Going lower would mean deleting behavior or packing code into dense lines.

## Plan checklist (section 3, phase 2)

| Item | State |
|---|---|
| `HOST_SPECS` table; no host-name checks outside it | Done in scope. Leftovers are listed below. |
| Status union + exhaustive formatter | Done. It is named `HostOutcome`, not `HarnessWrite`. |
| `FileSnapshot`, `OpencodeConfig` as unions | Done |
| `existingOpencodeServer` as a union | Replaced by `opencodeServerEntry(): unknown`, where `undefined` means absent. JSON can never hold `undefined`, so the two cases cannot mix. The old `{ found, value? }` allowed `{ found: true }` with no value. |
| One owned-skill installer | Done (`installOwnedFiles`) |
| Doctor reuses the init parsers; only `ENOENT` counts as missing | Done (`readOptional`) |
| Init detects hosts once | Done: `installHosts({ hits })` and `configureInteractiveHooks(values, hits)` get the same hits |

## Bug-to-test rows (all in `test/regressions/hosts.test.ts`)

| Commit | Test name starts with |
|---|---|
| `5845290` | "init wraps npx and pnpm dlx in cmd /c…", "doctor unwraps cmd /c npx…", "doctor flags .cmd and .exe package runners…", "doctor checks drive-letter paths…" (all use `path.win32`) |
| `199e4d2` | "an entry with extra user settings and the same launch is unchanged; a replace keeps those settings" |
| `07e1901` | "doctor accepts a remote context-eng server" (fails if the fix is reverted) |
| `696b055` | "init reads comments in opencode.json…", "init uses an existing opencode.jsonc but never rewrites one with comments" |
| `0728ab2` | "doctor and init agree on the OpenCode server for any config" (fast-check, 150 runs) |
| `b72a31c` | "fillTemplate inserts any value literally…" (fast-check) |
| `01462be` | "doctor warns when the rules file OpenCode loads lost the context-eng instructions" |
| `77ef785` | "refuses a Claude recall install when the project's shared settings.json already has one" (fails if the fix is reverted), plus two owner-flag properties |
| `7a63b1e` | "reinstalling global recall from a symlinked home folder…" plus 3 table cases (both scope orders for Codex, global twice for Claude). All 4 fail if `canonical()` is reverted. |
| `4c00dc1` | 3 tests: an unreadable config is a finding, every Codex header form, a non-object entry |

## Invariants enforced (`test/invariants/hosts.test.ts`)

| # | Invariant | Test |
|---|---|---|
| 8 | Marked-block upsert is idempotent and keeps the text outside the markers | fast-check property over text with no markers (new) |
| 9 | Installers only change files with their owner tag; a failed install rolls back | fast-check over 6 installers × file states × failure points |
| 10 | Config edits keep unrelated JSON and TOML keys | 4 properties: `upsertMcpJson`, `upsertOpencodeJson`, `upsertCodexServer`, `mergeCommandHookConfig` |

**Invariant 8 counterexamples** (in `upsertMarkedBlock`, `src/cli/main.ts`, phase 4a):
- `"a\n<!-- context-eng:start -->\nb"`: the first run appends a block. The second run treats the stray start marker as ours and **deletes `b`**.
- An end marker before a start marker: every run appends **another** block.

## Pitfalls hit

- `??` treats a JSON `null` as missing, so the code uses `!== undefined` wherever `null` must still count as present or be refused.
- With `exactOptionalPropertyTypes`, passing `options.fileOps` on through an optional field needs `| undefined`. Making `fileOps` a second parameter of `installOwnedFiles` avoids that.
- Under a symlinked home, the "other scope" hook file can be this same file spelled another way. Compare real paths, never strings.
- Node's keypress decoder would replace the hand-written key splitter, but it reads ESC followed by a key as one meta-key. That changes behavior, so the splitter stays.

## Known leftovers for phase 4a

- `src/hosts/recall-hook.ts`: `value !== "claude" && value !== "codex"` (`parseRecallHarness`), `harness === "claude"` (line 62) and `options.harness === "claude" ? "/recall" : "$recall"` (line 119). `RECALL_HARNESSES` repeats "hosts whose `memory.kind` is `hooks`".
- `src/cli/main.ts`: `id === "opencode"` in `configureMemoryHooks`, `registered("claude")` and `registered("opencode")`, the `values["claude-only"] ? "claude"` list (should be derived from `HOST_SPECS[id].onlyFlag`), and hard-coded pointer paths that repeat `HOST_SPECS[id].rules`.
- The `label`, `onlyFlag`, `rules.project` and `rules.frontmatter` spec fields are kept only for the pointer writers and the flag table that phase 4a will write.
- `assertNever` sits in `harness.ts` because `src/lib/errors.ts` is outside this phase. Move it there.
- `main.ts` swallows errors with `catch { return undefined }` in `durableMcpRuntime` and `catch { return false }` in `confirmHarnessReplacement`.
- The invariant 8 counterexamples above.
