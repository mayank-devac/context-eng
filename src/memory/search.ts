import {
  MAX_EXHAUSTIVE_SEARCH_ROWS,
  MAX_EXHAUSTIVE_SEARCH_TOKENS,
  MAX_HITS,
  MAX_JEV_EVALUATE_COUNT,
  MAX_READ_TOKENS,
  MAX_SEARCH_CATEGORIES,
  canonicalCategory,
  type Category,
  type Scope,
  type ScopeChoice,
} from "./categories.js";
import { nowSeconds, toMemory, type Db, type Memory, type MemoryRow } from "./db.js";
import { buildFtsQuery, correctTypoQuery, keywords, lexicalQueryTerms, normalizeLabel, normalizeLabels } from "./text.js";

export type EngineErrorCode =
  | "INVALID_CATEGORY"
  | "INVALID_CATEGORIES"
  | "NEAR_CATEGORY"
  | "INVALID_SCOPE"
  | "INVALID_FILTER"
  | "INVALID_TIME"
  | "INVALID_SORT"
  | "INVALID_LIMIT"
  | "EMPTY_CONTENT"
  | "TOO_LONG"
  | "NOT_ONE_STATEMENT"
  | "NOT_FOUND"
  | "AMBIGUOUS_LINE"
  | "LINE_ID_MISMATCH"
  | "NOT_STAGING"
  | "INVALID_PROJECT_PATH"
  | "PROJECT_NOT_BOUND"
  | "PROJECT_CHANGED"
  | "INVALID_IMPORTANCE";

export class EngineError extends Error {
  constructor(
    public readonly code: EngineErrorCode,
    message: string,
    public readonly near?: { requested: string; existing: string },
  ) {
    super(message);
    this.name = "EngineError";
  }
}

export interface SearchHit extends Memory {
  score: number;
}

export type MatchMode = "any" | "all";
export interface ListFilter {
  values: string[];
  match?: MatchMode | undefined;
}
export interface TimeFilter {
  field?: "created" | "updated" | undefined;
  preset?: "this_week" | "this_month" | undefined;
  from?: string | undefined;
  to?: string | undefined;
}
export interface SearchFilters {
  scope?: ScopeChoice | undefined;
  includeStaging?: boolean | undefined;
  minImportance?: number | undefined;
  subject?: string | undefined;
  topics?: ListFilter | undefined;
  tags?: ListFilter | undefined;
  links?: ListFilter | undefined;
  time?: TimeFilter | undefined;
}
export interface SearchHints {
  topics?: string[] | undefined;
  tags?: string[] | undefined;
  links?: string[] | undefined;
  categories?: Category[] | undefined;
}
export interface SearchSort {
  by: "relevance" | "updated" | "created" | "importance";
  order?: "asc" | "desc" | undefined;
}
export interface SearchInput {
  query: string;
  /** Omit to search every category available in the selected scope(s). */
  categories?: Category[] | undefined;
  filters?: SearchFilters | undefined;
  hints?: SearchHints | undefined;
  sort?: SearchSort | undefined;
  /** An integer from 1 to MAX_HITS; defaults to MAX_HITS. */
  limit?: number | undefined;
}

export interface SearchResult {
  query: string;
  hits: SearchHit[];
  total_tokens: number;
  budget: { max_hits: number; max_tokens: number };
  sort: Required<SearchSort>;
  eligible_count: number;
  used_fts: boolean;
  retrieval: {
    mode: "small" | "large";
    candidate_count: number;
    eligible_tokens: number;
    channels: RetrievalChannel[];
  };
}

export type RetrievalChannel = "all" | "fts" | "labels" | "typo" | "fill";

export interface SearchCandidate {
  hit: SearchHit;
  channels: RetrievalChannel[];
  matchedLabels: string[];
  categoryHintBoosted: boolean;
}

export interface SearchDebugSnapshot {
  result: SearchResult;
  eligible: SearchHit[];
  candidates: SearchCandidate[];
  correctedQuery?: string;
}

/** One category database to read, and the scope its rows belong to. */
export interface SearchSource {
  db: Db;
  scope: Scope;
}

/** Search input after validation. `categories` undefined means every category in `scopes`. */
export interface NormalizedSearch {
  query: string;
  categories: string[] | undefined;
  filters: SearchFilters;
  hints: { topics: string[]; tags: string[]; links: string[]; categories: string[] };
  sort: Required<SearchSort>;
  limit: number;
  scopes: Scope[];
  time: { field: "created_at" | "updated_at"; from?: number; to?: number } | undefined;
}

const CHANNEL_ORDER: readonly RetrievalChannel[] = ["fts", "labels", "typo", "fill"];
const SORT_VALUE: Record<SearchSort["by"], (hit: SearchHit) => number> = {
  relevance: (hit) => hit.score,
  updated: (hit) => hit.updated_at,
  created: (hit) => hit.created_at,
  importance: (hit) => hit.importance,
};

/**
 * Checks what TypeScript and the MCP schema cannot: the hit cap is a real integer, names stay unique after
 * normalization, and time bounds parse. Enum checks stay because `inspect:search --input` passes raw JSON.
 */
export function normalizeSearch(input: SearchInput): NormalizedSearch {
  const limit = input.limit ?? MAX_HITS;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_HITS) {
    throw new EngineError("INVALID_LIMIT", `limit must be an integer from 1 to ${MAX_HITS}`);
  }
  const sort: Required<SearchSort> = { by: input.sort?.by ?? "relevance", order: input.sort?.order ?? "desc" };
  if (!Object.hasOwn(SORT_VALUE, sort.by) || (sort.order !== "asc" && sort.order !== "desc")) {
    throw new EngineError("INVALID_SORT", "sort.by must be relevance, updated, created, or importance; order asc or desc");
  }
  const filters = input.filters ?? {};
  const scope = filters.scope ?? "both";
  return {
    query: input.query,
    categories: uniqueCategories("categories", input.categories, "INVALID_CATEGORIES"),
    filters,
    hints: {
      topics: hintLabels("hints.topics", input.hints?.topics),
      tags: hintLabels("hints.tags", input.hints?.tags),
      links: hintLabels("hints.links", input.hints?.links),
      categories: uniqueCategories("hints.categories", input.hints?.categories, "INVALID_FILTER") ?? [],
    },
    sort,
    limit,
    scopes: scope === "both" ? ["global", "project"] : [scope],
    time: normalizeTime(filters.time),
  };
}

function uniqueCategories(name: string, values: readonly Category[] | undefined, code: EngineErrorCode): string[] | undefined {
  if (values === undefined) return undefined;
  const canonical = [...new Set(values.map(canonicalCategory))];
  if (values.length < 1 || values.length > MAX_SEARCH_CATEGORIES || canonical.length !== values.length) {
    throw new EngineError(code, `${name} must hold 1 to ${MAX_SEARCH_CATEGORIES} values that are unique after normalization`);
  }
  return canonical;
}

function hintLabels(name: string, values: readonly string[] | undefined): string[] {
  const normalized = normalizeLabels(values);
  if (values !== undefined && normalized.length !== values.length) {
    throw new EngineError("INVALID_FILTER", `${name} values must be unique and non-empty after normalization`);
  }
  return normalized;
}

function normalizeTime(time: TimeFilter | undefined): NormalizedSearch["time"] {
  if (!time) return undefined;
  if (time.preset && (time.from || time.to)) {
    throw new EngineError("INVALID_TIME", "time preset cannot be combined with from or to");
  }
  if (time.field !== undefined && time.field !== "created" && time.field !== "updated") {
    throw new EngineError("INVALID_TIME", "time field must be created or updated");
  }
  const field = time.field === "created" ? "created_at" : "updated_at";
  if (time.preset) return { field, from: presetStart(time.preset), to: nowSeconds() };
  const from = parseIsoTime(time.from, "from");
  const to = parseIsoTime(time.to, "to");
  if (from !== undefined && to !== undefined && from > to) {
    throw new EngineError("INVALID_TIME", "time.from must not be after time.to");
  }
  return { field, ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}) };
}

/** Local midnight on the first day of this month, or on this week's Monday. */
function presetStart(preset: string): number {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  if (preset === "this_month") start.setDate(1);
  else if (preset === "this_week") start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  else throw new EngineError("INVALID_TIME", "time preset must be this_week or this_month");
  return Math.floor(start.getTime() / 1000);
}

function parseIsoTime(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) throw new EngineError("INVALID_TIME", `time.${name} must be ISO-8601`);
  return Math.floor(milliseconds / 1000);
}

function sqlFilter({ filters, time }: NormalizedSearch): { sql: string; params: unknown[] } {
  const clauses = ["m.active = 1"];
  const params: unknown[] = [];
  const where = (clause: string, ...values: unknown[]) => {
    clauses.push(clause);
    params.push(...values);
  };
  if (!filters.includeStaging) where("m.chat_id IS NULL");
  if (filters.minImportance !== undefined) where("m.importance >= ?", filters.minImportance);
  if (filters.subject !== undefined) where("m.subject = ?", normalizeLabel(filters.subject));
  if (time?.from !== undefined) where(`m.${time.field} >= ?`, time.from);
  if (time?.to !== undefined) where(`m.${time.field} <= ?`, time.to);
  for (const [kind, filter] of [["topic", filters.topics], ["tag", filters.tags], ["link", filters.links]] as const) {
    const values = normalizeLabels(filter?.values);
    if (values.length === 0) continue;
    const labelRows = `FROM memory_labels label WHERE label.memory_id = m.id AND label.kind = ?
      AND label.value IN (${values.map(() => "?").join(", ")})`;
    if (filter?.match === "all") where(`(SELECT COUNT(DISTINCT label.value) ${labelRows}) = ?`, kind, ...values, values.length);
    else where(`EXISTS (SELECT 1 ${labelRows})`, kind, ...values);
  }
  return { sql: clauses.join(" AND "), params };
}

/**
 * Small notebooks (at most 60 rows and 12,000 tokens) go to Jev whole. Otherwise candidates are FTS and
 * exact hint-label matches, with one typo-corrected FTS retry when FTS finds nothing in a large notebook,
 * and in large mode a fill up to Jev's 90-candidate cap. Local search (`forJev` false) applies the
 * hit and token budget; for Jev the gate applies it after scoring.
 */
export function selectCandidates(search: NormalizedSearch, sources: readonly SearchSource[], forJev: boolean): SearchDebugSnapshot {
  const filter = sqlFilter(search);
  const eligible = sources.flatMap(({ db, scope }) =>
    (db.prepare(`SELECT m.* FROM memories m WHERE ${filter.sql}`).all(...filter.params) as MemoryRow[])
      .map((row) => toHit(row, scope, row.importance)));
  const eligibleTokens = totalTokens(eligible);
  const mode = eligible.length <= MAX_EXHAUSTIVE_SEARCH_ROWS && eligibleTokens <= MAX_EXHAUSTIVE_SEARCH_TOKENS
    ? "small"
    : "large";

  const snapshot = (candidates: SearchCandidate[], usedFts: boolean, channels: RetrievalChannel[], correctedQuery?: string) => {
    const sorted = sortHits(candidates.map((candidate) => candidate.hit), search.sort);
    const hits = forJev ? sorted : budgetHits(sorted, search.limit, MAX_READ_TOKENS);
    const result: SearchResult = {
      query: search.query,
      hits,
      total_tokens: totalTokens(hits),
      budget: { max_hits: search.limit, max_tokens: MAX_READ_TOKENS },
      sort: search.sort,
      eligible_count: eligible.length,
      used_fts: usedFts,
      retrieval: { mode, eligible_tokens: eligibleTokens, channels, candidate_count: candidates.length },
    };
    return { result, eligible, candidates, ...(correctedQuery !== undefined ? { correctedQuery } : {}) };
  };

  if (forJev && mode === "small") {
    const everything = eligible.map((hit) => ({ hit, channels: ["all" as const], matchedLabels: [], categoryHintBoosted: false }));
    return snapshot(everything, false, ["all"]);
  }
  let fts = ftsScores(sources, filter, search.query);
  let usedTypo = false;
  let correctedQuery: string | undefined;
  if (mode === "large" && fts.size === 0) {
    const vocabulary = eligible.map((hit) =>
      [hit.content, hit.subject, ...hit.topics, ...hit.tags, ...hit.links].filter(Boolean).join(" "));
    correctedQuery = correctTypoQuery(search.query, vocabulary) ?? undefined;
    if (correctedQuery !== undefined) {
      fts = ftsScores(sources, filter, correctedQuery);
      usedTypo = fts.size > 0;
    }
  }
  const candidates = mergeCandidates(eligible, fts, search, { fill: mode === "large", usedTypo });
  const channels = CHANNEL_ORDER.filter((channel) => candidates.some((candidate) => candidate.channels.includes(channel)));
  return snapshot(candidates, fts.size > 0, channels, correctedQuery);
}

function toHit(row: MemoryRow, scope: Scope, score: number): SearchHit {
  return { ...toMemory(row, scope), score };
}

/** FTS relevance by memory id: 75% BM25 (relative to the best match), 15% query coverage, 10% importance. */
function ftsScores(sources: readonly SearchSource[], filter: { sql: string; params: unknown[] }, query: string): Map<string, number> {
  const match = buildFtsQuery(query);
  if (!match) return new Map();
  const queryTerms = lexicalQueryTerms(query);
  const matches = sources.flatMap(({ db }) =>
    (db.prepare(
      `SELECT m.*, bm25(memories_fts, 1.0, 0.7, 0.5, 0.5, 0.4) AS rank
       FROM memories_fts JOIN memories m ON m.rowid = memories_fts.rowid
       WHERE memories_fts MATCH ? AND ${filter.sql}`,
    ).all(match, ...filter.params) as Array<MemoryRow & { rank: number }>)
      .map((row) => ({ row, lexical: Math.max(0, -row.rank), coverage: lexicalCoverage(queryTerms, row) }))
      // Long queries need a quarter of their terms present, so one shared word cannot match.
      .filter(({ coverage }) => queryTerms.length < 4 || coverage >= 0.25));
  const maxLexical = matches.reduce((max, { lexical }) => Math.max(max, lexical), 0) || 1;
  return new Map(matches.map(({ row, lexical, coverage }) =>
    [row.id, round(0.75 * (lexical / maxLexical) + 0.15 * coverage + 0.1 * row.importance)]));
}

function lexicalCoverage(queryTerms: readonly string[], row: MemoryRow): number {
  if (queryTerms.length === 0) return 1;
  const available = new Set(keywords([row.content, row.subject, row.topics, row.tags, row.links].filter(Boolean).join(" ")));
  return queryTerms.filter((term) => available.has(term)).length / queryTerms.length;
}

/**
 * Ranks rows with a signal first (FTS and labels > labels > FTS; then signal strength), and in large mode
 * fills the rest of Jev's cap with unsignaled rows: project first, category hints, importance, recency.
 */
function mergeCandidates(
  eligible: readonly SearchHit[],
  fts: ReadonlyMap<string, number>,
  { hints }: NormalizedSearch,
  options: { fill: boolean; usedTypo: boolean },
): SearchCandidate[] {
  const labelHintCount = hints.topics.length + hints.tags.length + hints.links.length;
  // Category canonicalization (NFKC + lower case) is not free; most searches pass no category hints.
  const hintedCategories = new Map<string, boolean>();
  const hinted = (hit: SearchHit) => {
    if (hints.categories.length === 0) return false;
    let found = hintedCategories.get(hit.category);
    if (found === undefined) {
      found = hints.categories.includes(canonicalCategory(hit.category));
      hintedCategories.set(hit.category, found);
    }
    return found;
  };
  const signaled = eligible.flatMap((hit): SearchCandidate[] => {
    const ftsScore = fts.get(hit.id);
    const matchedLabels = matchingHintLabels(hit, hints);
    if (ftsScore === undefined && matchedLabels.length === 0) return [];
    const bucket = (ftsScore === undefined ? 0 : 1) + (matchedLabels.length > 0 ? 2 : 0);
    const signal = ftsScore ?? matchedLabels.length / labelHintCount;
    const channels: RetrievalChannel[] = [];
    if (ftsScore !== undefined) channels.push("fts");
    if (matchedLabels.length > 0) channels.push("labels");
    if (ftsScore !== undefined && options.usedTypo) channels.push("typo");
    return [{
      hit: { ...hit, score: bucket + signal + (hinted(hit) ? 0.05 : 0) },
      channels,
      matchedLabels,
      categoryHintBoosted: hinted(hit),
    }];
  }).sort((left, right) => candidateOrder(left.hit, right.hit));
  if (!options.fill || signaled.length >= MAX_JEV_EVALUATE_COUNT) return signaled;

  const signaledIds = new Set(signaled.map((candidate) => candidate.hit.id));
  const fillers = eligible
    .filter((hit) => !signaledIds.has(hit.id))
    .sort((a, b) =>
      compareScope(a, b) || Number(hinted(b)) - Number(hinted(a)) || b.importance - a.importance || newestThenId(a, b))
    .slice(0, MAX_JEV_EVALUATE_COUNT - signaled.length)
    .map((hit): SearchCandidate => ({
      hit: { ...hit, score: hit.importance * 0.1 },
      channels: ["fill"],
      matchedLabels: [],
      categoryHintBoosted: hinted(hit),
    }));
  return [...signaled, ...fillers];
}

function matchingHintLabels(hit: SearchHit, hints: NormalizedSearch["hints"]): string[] {
  return [
    ...intersectionValues("topic", hit.topics, hints.topics),
    ...intersectionValues("tag", hit.tags, hints.tags),
    ...intersectionValues("link", hit.links, hints.links),
  ];
}

function intersectionValues(kind: string, values: readonly string[], hints: readonly string[]): string[] {
  const available = new Set(values);
  return hints.filter((hint) => available.has(hint)).map((hint) => `${kind}:${hint}`);
}

export function sortHits<T extends SearchHit>(hits: readonly T[], sort: Required<SearchSort>): T[] {
  const value = SORT_VALUE[sort.by];
  const direction = sort.order === "asc" ? 1 : -1;
  const sorted = [...hits].sort((a, b) =>
    direction * (value(a) - value(b)) || compareScope(a, b) || newestThenId(a, b));
  return sort.by === "relevance" ? applySubjectPrecedence(sorted) : sorted;
}

export function totalTokens(hits: readonly SearchHit[]): number {
  return hits.reduce((sum, hit) => sum + hit.tokens, 0);
}

/** The last tie-breaks of every ordering: newer first, then id, so results never depend on read order. */
function newestThenId(a: SearchHit, b: SearchHit): number {
  return b.updated_at - a.updated_at || a.id.localeCompare(b.id);
}

/** Takes hits in order until `limit`, skipping any hit that would push the total past `maxTokens`. */
export function budgetHits<T extends SearchHit>(hits: readonly T[], limit: number, maxTokens: number): T[] {
  const selected: T[] = [];
  let tokens = 0;
  for (const hit of hits) {
    if (selected.length >= limit) break;
    if (tokens + hit.tokens > maxTokens) continue;
    selected.push(hit);
    tokens += hit.tokens;
  }
  return selected;
}

/** Scores are reported to three decimals. */
export function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function candidateOrder(a: SearchHit, b: SearchHit): number {
  return b.score - a.score || compareScope(a, b) || b.importance - a.importance ||
    newestThenId(a, b);
}

/** Among hits sharing a subject, project beats global and newer beats older, keeping the group's slots. */
function applySubjectPrecedence<T extends SearchHit>(hits: T[]): T[] {
  const indexesBySubject = new Map<string, number[]>();
  for (const [index, hit] of hits.entries()) {
    const subject = normalizeLabel(hit.subject ?? "");
    if (subject.length === 0) continue;
    const indexes = indexesBySubject.get(subject) ?? [];
    indexes.push(index);
    indexesBySubject.set(subject, indexes);
  }
  const ordered = [...hits];
  for (const indexes of indexesBySubject.values()) {
    if (indexes.length < 2) continue;
    const group = indexes
      .map((index) => hits[index]!)
      .sort((a, b) => compareScope(a, b) || b.updated_at - a.updated_at || b.score - a.score);
    indexes.forEach((index, groupIndex) => {
      ordered[index] = group[groupIndex]!;
    });
  }
  return ordered;
}

function compareScope(a: SearchHit, b: SearchHit): number {
  if (a.scope === b.scope) return 0;
  return a.scope === "project" ? -1 : 1;
}
