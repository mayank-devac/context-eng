import { describe, expect, it, vi } from "vitest";
import {
  NOT_RELEVANT_MESSAGE,
  TOO_LARGE_TO_EVALUATE_MESSAGE,
  relevanceOutcome,
  renderMemoryContext,
} from "../../src/retrieval/retrieval.js";
import { MAX_JEV_EVALUATE_COUNT } from "../../src/memory/categories.js";
import { TypeSafeError, type RelevanceEvaluator } from "../../src/retrieval/typesafe.js";
import { gate, hit, hits, searchResult } from "./fixtures.js";

const scoring = (score: (index: number) => number): RelevanceEvaluator => ({
  evaluate: async (_query, candidates) => candidates.map((_, index) => score(index)),
});

describe("Jev relevance gate", () => {
  it("returns only contexts strictly above 50 percent", async () => {
    const scores = [0.501, 0.5, 0.1];
    const { result } = await gate(searchResult([hit("above"), hit("boundary"), hit("below")]), scoring((index) => scores[index]!));
    expect(result.hits.map((candidate) => candidate.id)).toEqual(["above"]);
    expect(result.hits[0]?.relevance).toBe(0.501);
    expect(result.rejected_count).toBe(2);
    expect(result.total_tokens).toBe(5);
    expect(result.message).toBeUndefined();
  });

  it("returns the not-relevant message when no context passes", async () => {
    const { result } = await gate(searchResult(hits(3)), scoring(() => 0.5));
    expect(result.hits).toEqual([]);
    expect(result.message).toBe(NOT_RELEVANT_MESSAGE);
  });

  it("does not call Jev when there are no candidates", async () => {
    const evaluate = vi.fn(async () => []);
    const { result } = await gate(searchResult([]), { evaluate });
    expect(evaluate).not.toHaveBeenCalled();
    expect(result.message).toBe(NOT_RELEVANT_MESSAGE);
  });

  it("evaluates the first 90 above the cap and appends the too-large message", async () => {
    let received = 0;
    const { result, scores } = await gate(searchResult(hits(MAX_JEV_EVALUATE_COUNT + 1)), {
      evaluate: async (_query, candidates) => {
        received = candidates.length;
        return candidates.map((_, index) => (index === 0 ? 0.9 : 0.1));
      },
    });
    expect(received).toBe(90);
    expect(scores.size).toBe(90);
    expect(result.hits.map((candidate) => candidate.id)).toEqual(["c-0"]);
    expect(result.message).toBe(TOO_LARGE_TO_EVALUATE_MESSAGE);
    expect(result.rejected_count).toBe(90);
  });

  it("adds no too-large message for exactly 90 candidates", async () => {
    const { result } = await gate(searchResult(hits(MAX_JEV_EVALUATE_COUNT)), scoring((index) => (index === 0 ? 0.9 : 0.1)));
    expect(result.hits.map((candidate) => candidate.id)).toEqual(["c-0"]);
    expect(result.message).toBeUndefined();
  });

  it("returns not-relevant, not too-large, when nothing above the cap passes", async () => {
    const { result } = await gate(searchResult(hits(MAX_JEV_EVALUATE_COUNT + 1)), scoring(() => 0.1));
    expect(result.hits).toEqual([]);
    expect(result.message).toBe(NOT_RELEVANT_MESSAGE);
  });

  it("returns 50 gated notes plus too-large when more than 90 pass", async () => {
    const { result } = await gate(searchResult(hits(MAX_JEV_EVALUATE_COUNT + 1)), scoring(() => 0.9));
    expect(result.hits).toHaveLength(50);
    expect(result.message).toBe(TOO_LARGE_TO_EVALUATE_MESSAGE);
  });
});

describe("retrieval outcome", () => {
  const prepared = searchResult([hit("jev")]);
  const local = searchResult([hit("local")]);

  it("stays local without an evaluator or without a key", async () => {
    const unavailable: RelevanceEvaluator = { available: () => false, evaluate: vi.fn() };
    for (const evaluator of [undefined, unavailable]) {
      await expect(relevanceOutcome(() => prepared, () => local, evaluator)).resolves.toEqual({ kind: "local", result: local });
    }
    expect(unavailable.evaluate).not.toHaveBeenCalled();
  });

  it("falls back to the local search with the reason when Jev fails", async () => {
    const failing: RelevanceEvaluator = { evaluate: async () => Promise.reject(new TypeSafeError("service offline")) };
    await expect(relevanceOutcome(() => prepared, () => local, failing)).resolves.toEqual({
      kind: "fallback", reason: "service offline", result: local,
    });
    const wrongCount: RelevanceEvaluator = { evaluate: async () => [0.9, 0.9] };
    await expect(relevanceOutcome(() => prepared, () => local, wrongCount)).resolves.toMatchObject({
      kind: "fallback", reason: "TypeSafe relevance evaluation returned the wrong number of scores.",
    });
  });

  it("lets errors that are not Jev failures through", async () => {
    const broken: RelevanceEvaluator = { evaluate: async () => Promise.reject(new RangeError("bug")) };
    await expect(relevanceOutcome(() => prepared, () => local, broken)).rejects.toThrow(RangeError);
  });

  it("renders every outcome kind through one text format", async () => {
    const memory = "[last updated: 1970-01-01T00:00:01.000Z | category: decision | project: /repo]";
    expect(renderMemoryContext({ kind: "local", result: local }, "/repo"))
      .toBe(`retrieval: small · eligible 1\n\n${memory}\nMemory local is useful.`);
    expect(renderMemoryContext({ kind: "fallback", reason: "x", result: searchResult([]) }, undefined))
      .toBe(`retrieval: small · eligible 0\n\n${NOT_RELEVANT_MESSAGE}`);
    const tooLarge = await gate(
      { ...searchResult(hits(91)), retrieval: { mode: "large", candidate_count: 91, eligible_tokens: 0, channels: ["fts", "fill"] } },
      scoring((index) => (index === 0 ? 0.9 : 0)),
    );
    expect(renderMemoryContext(tooLarge, undefined)).toBe([
      "retrieval: large · 90 candidates · fts+fill",
      "[last updated: 1970-01-01T00:00:01.000Z | category: decision | project: unbound]\nMemory c-0 is useful.",
      TOO_LARGE_TO_EVALUATE_MESSAGE,
    ].join("\n\n"));
  });
});
