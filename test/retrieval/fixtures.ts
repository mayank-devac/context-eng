import { MAX_HITS, MAX_READ_TOKENS } from "../../src/memory/categories.js";
import type { SearchHit, SearchResult } from "../../src/memory/engine.js";
import { relevanceOutcome } from "../../src/retrieval/retrieval.js";
import type { RelevanceEvaluator } from "../../src/retrieval/typesafe.js";

export function hit(id: string, overrides: Partial<SearchHit> = {}): SearchHit {
  return {
    id,
    scope: "project",
    category: "decision",
    content: `Memory ${id} is useful.`,
    topics: [],
    tags: [],
    links: [],
    importance: 0.5,
    staging: false,
    active: true,
    tokens: 5,
    created_at: 1,
    updated_at: 1,
    score: 0.7,
    ...overrides,
  };
}

export function searchResult(hits: SearchHit[]): SearchResult {
  return {
    query: "useful memory",
    hits,
    total_tokens: hits.reduce((sum, candidate) => sum + candidate.tokens, 0),
    budget: { max_hits: MAX_HITS, max_tokens: MAX_READ_TOKENS },
    sort: { by: "relevance", order: "desc" },
    eligible_count: hits.length,
    used_fts: false,
    retrieval: { mode: "small", candidate_count: hits.length, eligible_tokens: 0, channels: ["all"] },
  };
}

export const hits = (count: number) => Array.from({ length: count }, (_, index) => hit(`c-${index}`));

/** Runs the Jev gate on `result` and fails the test unless Jev answered. */
export async function gate(result: SearchResult, evaluator: RelevanceEvaluator) {
  const outcome = await relevanceOutcome(() => result, () => {
    throw new Error("local search must not run");
  }, evaluator);
  if (outcome.kind !== "evaluated") throw new Error(`expected an evaluated outcome, got ${outcome.kind}`);
  return outcome;
}

/** A fetch that answers like Jev, recording the contexts of every batch it receives. */
export function fakeJev(answer: (context: string) => unknown = () => ({ type: "noul", noul: 0.9 })) {
  const batches: string[][] = [];
  const fetcher: typeof fetch = async (_url, init) => {
    const { state } = JSON.parse(String(init?.body)) as { state: { contexts: string[] } };
    batches.push(state.contexts);
    const answers = Object.fromEntries(state.contexts.map((context, index) => [`context_${index}`, answer(context)]));
    return Response.json({ answers });
  };
  return { batches, fetcher };
}
