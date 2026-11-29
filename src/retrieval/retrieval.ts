import { MAX_JEV_EVALUATE_COUNT } from "../memory/categories.js";
import type { Engine } from "../memory/engine.js";
import { budgetHits, round, sortHits, totalTokens, type SearchHit, type SearchInput, type SearchResult } from "../memory/search.js";
import { TypeSafeError, type RelevanceEvaluator } from "./typesafe.js";

/** Jev keeps a memory only when its score is strictly above this. */
export const RELEVANCE_THRESHOLD = 0.5;
export const NOT_RELEVANT_MESSAGE =
  "no matching memory. after work, memory_create if something happened like a decision , preferences , workflow , mistakes , instructions and you need to save it for later.";
export const TOO_LARGE_TO_EVALUATE_MESSAGE = "Memory is too large to evaluate.";

export interface RelevantSearchResult extends Omit<SearchResult, "hits"> {
  hits: Array<SearchHit & { relevance: number }>;
  rejected_count: number;
  message?: string;
}

/** How a search was answered. `scores` maps each candidate Jev saw to its raw score. */
export type RetrievalOutcome =
  | { kind: "local"; result: SearchResult }
  | Evaluated
  | { kind: "fallback"; reason: string; result: SearchResult };
export type Evaluated = { kind: "evaluated"; result: RelevantSearchResult; scores: ReadonlyMap<string, number> };

/**
 * Jev gates the `prepared` candidates when the evaluator has a key; with no key, or when Jev
 * fails with a TypeSafeError, the `local` search answers instead. Other errors propagate.
 */
export async function relevanceOutcome(
  prepared: () => SearchResult,
  local: () => SearchResult,
  evaluator: RelevanceEvaluator | undefined,
): Promise<RetrievalOutcome> {
  if (!evaluator || evaluator.available?.() === false) return { kind: "local", result: local() };
  try {
    return await applyRelevanceGate(prepared(), evaluator);
  } catch (error) {
    if (!(error instanceof TypeSafeError)) throw error;
    return { kind: "fallback", reason: error.message, result: local() };
  }
}

/** The search behind MCP memory_search, CLI recall and the recall hook. */
export async function retrieveMemories(
  engine: Engine,
  input: SearchInput,
  evaluator?: RelevanceEvaluator,
): Promise<RetrievalOutcome> {
  const outcome = await relevanceOutcome(() => engine.prepareSearch(input), () => engine.search(input), evaluator);
  if (outcome.kind === "fallback") {
    process.stderr.write(`[context-eng] Jev unavailable; using FTS5 fallback: ${outcome.reason}\n`);
  }
  return outcome;
}

async function applyRelevanceGate(result: SearchResult, evaluator: RelevanceEvaluator): Promise<Evaluated> {
  const candidates = result.hits.slice(0, MAX_JEV_EVALUATE_COUNT);
  const scores = candidates.length === 0 ? [] : await evaluator.evaluate(result.query, candidates);
  if (scores.length !== candidates.length) {
    throw new TypeSafeError("TypeSafe relevance evaluation returned the wrong number of scores.");
  }
  const scored = candidates.map((hit, index) => ({ hit, score: scores[index]! }));
  const approved = scored
    .filter(({ score }) => score > RELEVANCE_THRESHOLD)
    .map(({ hit, score }) => ({ ...hit, score: round(score), relevance: round(score) }));
  const hits = budgetHits(sortHits(approved, result.sort), result.budget.max_hits, result.budget.max_tokens);
  const message = hits.length === 0 ? NOT_RELEVANT_MESSAGE
    : result.hits.length > MAX_JEV_EVALUATE_COUNT ? TOO_LARGE_TO_EVALUATE_MESSAGE
    : undefined;
  return {
    kind: "evaluated",
    result: {
      ...result,
      hits,
      total_tokens: totalTokens(hits),
      rejected_count: result.hits.length - approved.length,
      ...(message === undefined ? {} : { message }),
    },
    scores: new Map(scored.map(({ hit, score }) => [hit.id, score])),
  };
}

/** Where a memory comes from and when it last changed, as both memory_search and the recall hook show it. */
export function memoryProvenance(hit: SearchHit, projectPath: string | undefined): { project: string; updated: string } {
  return {
    project: hit.scope === "global" ? "global" : projectPath ?? "unbound",
    updated: new Date(hit.updated_at * 1000).toISOString(),
  };
}

/** The memory_search / recall text: one retrieval line, then each memory with its provenance. */
export function renderMemoryContext(outcome: RetrievalOutcome, projectPath: string | undefined): string {
  const { hits, retrieval, eligible_count: eligible } = outcome.result;
  const summary = retrieval.mode === "small"
    ? `retrieval: small · eligible ${eligible}`
    : `retrieval: large · ${Math.min(retrieval.candidate_count, MAX_JEV_EVALUATE_COUNT)} candidates · ${retrieval.channels.join("+") || "none"}`;
  const context = hits.map((hit) => {
    const { project, updated } = memoryProvenance(hit, projectPath);
    return `[last updated: ${updated} | category: ${hit.category} | project: ${project}]\n${hit.content}`;
  }).join("\n\n");
  const message = outcome.kind === "evaluated" ? outcome.result.message : undefined;
  return [summary, context, message ?? (context ? undefined : NOT_RELEVANT_MESSAGE)].filter(Boolean).join("\n\n");
}
