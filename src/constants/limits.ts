// Every size, count, threshold and timeout a developer may want to tune.
// Two kinds stay with their code: facts about a stored format (memory/db.ts) and the copy limit
// in cli/spawn-guard.ts, which must run before anything else loads.

// ── Writing memories ────────────────────────────────────────────────────────
export const MAX_MEMORY_TOKENS = 800;
/** Above this, Jev must agree that a new text is one statement (when Jev can be asked). */
export const STATEMENT_CHECK_TOKENS = 250;
/** A long text counts as one statement when Jev's yes-probability is strictly above this. */
export const ONE_STATEMENT_THRESHOLD = 0.5;
export const MAX_CATEGORY_LENGTH = 64;
/** A new category name at least this similar to an existing one (0 to 1) is treated as a typo. */
export const NEAR_CATEGORY_SIMILARITY = 0.8;

// ── Opening databases ───────────────────────────────────────────────────────
/** How long to wait for another context-eng process that holds a database lock. */
export const DB_LOCK_TIMEOUT_MS = 5000;
export const DB_LOCK_RETRY_MS = 10;

// ── Searching memories ──────────────────────────────────────────────────────
export const MAX_HITS = 50;
export const MAX_READ_TOKENS = 4000;
export const MAX_SEARCH_CATEGORIES = 4;
export const MAX_FILTER_VALUES = 10;
export const MAX_FILTER_VALUE_LENGTH = 64;
/** At or under both of these, every eligible memory goes to Jev instead of a pre-selection. */
export const MAX_EXHAUSTIVE_SEARCH_ROWS = 60;
export const MAX_EXHAUSTIVE_SEARCH_TOKENS = 12_000;

// ── Jev ─────────────────────────────────────────────────────────────────────
/** @context-eng-locked Jev request deadline. Do not change unless the user asks. */
export const DEFAULT_JEV_TIMEOUT_MS = 10_000;
/** Jev keeps a memory only when its score is strictly above this. */
export const RELEVANCE_THRESHOLD = 0.5;
/** Candidates per request. */
export const MAX_JEV_CANDIDATES = 30;
const MAX_JEV_REQUESTS = 3;
/** Invariant 7: Jev sees at most this many candidates per search. */
export const MAX_JEV_EVALUATE_COUNT = MAX_JEV_CANDIDATES * MAX_JEV_REQUESTS;

// ── Prompt hooks (these run on every prompt, so their deadlines are short) ──
export const HOOK_TIMEOUT_SECONDS = 5;
export const HOOK_JEV_TIMEOUT_MS = 1500;
export const HOOK_KEYCHAIN_TIMEOUT_MS = 500;
export const MAX_HOOK_INPUT_BYTES = 1024 * 1024;
/** Automatic recall skips shorter prompts. */
export const MIN_AUTOMATIC_WORDS = 2;
export const HOOK_RECALL_HITS = 5;
/** Invariant: the context a hook injects stays at or under this many tokens. */
export const MAX_CONTEXT_TOKENS = 1800;

// ── MCP server ──────────────────────────────────────────────────────────────
/** A client that never answers roots/list must not stall the first tool call for long. */
export const ROOTS_TIMEOUT_MS = 2_000;

// ── map.md summaries ────────────────────────────────────────────────────────
export const KEYWORDS_PER_COLLECTION = 8;
export const TOP_KEYWORDS = 12;
export const LINES_PER_COLLECTION = 12;
