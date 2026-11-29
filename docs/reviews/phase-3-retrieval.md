# Phase 3 review: retrieval

Scope: `src/retrieval/**`, `src/cli/inspect-cli.ts`, `test/retrieval/**`, retrieval invariant and regression tests.

## Result

| File | Before | After |
|---|---:|---:|
| `src/retrieval/retrieval.ts` | 46 | 98 |
| `src/retrieval/inspect.ts` | 208 | 136 |
| `src/retrieval/secrets.ts` | 184 | 126 |
| `src/retrieval/typesafe.ts` | 213 | 127 |
| `src/cli/inspect-cli.ts` | 97 | 76 |
| **Total** | **748** | **563** (−25 %) |

Tests: 308 → 324. `npm run check` passes.

`retrieval.ts` grew because the relevance gate moved there from `typesafe.ts`: the gate is retrieval policy, `typesafe.ts` is now only the HTTP client.

## Plan items

| Item | Status |
|---|---|
| One TypeSafe key loader with an optional timeout (was `loadTypeSafeApiKey`, `loadTypeSafeApiKeyWithin`, `resolveTypeSafeApiKey`) | Done: `loadTypeSafeApiKey({ timeoutMs })`; `loadTypeSafeEvaluator()` builds the evaluator for MCP, CLI recall, the hook and `inspect`. |
| Retrieval outcome as a union `local \| evaluated \| fallback{reason}` | Done: `RetrievalOutcome` in `retrieval.ts`, one `relevanceOutcome()` used by `retrieveMemories` and `runSearchInspection`. |
| One `isRecord`, one `errorMessage` | Done: `plainObject` from `lib/json-config.ts`, `errorMessage` from `lib/errors.ts`. |

## Other changes

- **Keychain is async everywhere.** `SecretStore.get/set` return promises (`AsyncEntry`), so `init` and the hook share one code path.
- **Hidden prompt uses `readline`** with a muted output stream instead of a hand-written raw-mode key loop (backspace, Ctrl+C, Ctrl+D handled by Node).
- **Jev response is validated in one place** (`jevScores`): exactly one score per candidate, each in `[0, 1]`; `NaN` fails.
- **Request timeout uses `AbortSignal.timeout`**; the timer no longer needs clearing or `unref`.
- **`init` key-setup text is a table** (`KEY_SETUP.fresh / replace`) instead of eight `replacing ? … : …` branches.
- **Dropped** the unused `endpoint` constructor option (`TYPESAFE_API_URL` still works).

## Invariants (plan section 5)

| # | Invariant | How it is enforced |
|---|---|---|
| 7 | Jev sees ≤ 90 candidates in batches ≤ 30; scores in `[0, 1]`; score count matches | Property tests in `test/invariants/retrieval.test.ts` ("Jev sees at most 90 candidates…", "any answer that is not a noul score…", "a score count that does not match…") |

## Bug-to-test rows

| Commit | Test |
|---|---|
| `f292ae0` keychain read capped at 500 ms | `test/regressions/retrieval.test.ts` "caps the recall hook's keychain read at 500 ms…" (fake timers, keychain that never answers) |
| `f292ae0` automatic recall skips `/x`, `$x`, one-word prompts | same file, property test "automatic recall skips host commands, one-word replies and blank prompts" |

## Pitfalls

- `vi.mock("@napi-rs/keyring")` must mock `AsyncEntry`, not `Entry`: every read now goes through the async API.
- `inspect:search --json` prints `SearchInspectionReport` as-is, so its field names and order are an output format. Do not rename them.

## Left for later phases

- `src/hosts/recall-hook.ts` still builds its context object by mutation (phase 4a: pure `decide(event)`).
- `src/mcp/server.ts` still defaults to `new TypeSafeRelevanceEvaluator()` (env key only) instead of `loadTypeSafeEvaluator()`; `main.ts` always passes one, so only library callers see it (phase 4b).
