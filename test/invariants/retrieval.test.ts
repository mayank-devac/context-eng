import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MAX_HITS, MAX_JEV_CANDIDATES, MAX_READ_TOKENS } from "../../src/memory/categories.js";
import {
  NOT_RELEVANT_MESSAGE,
  RELEVANCE_THRESHOLD,
  TOO_LARGE_TO_EVALUATE_MESSAGE,
  relevanceOutcome,
  renderMemoryContext,
} from "../../src/retrieval/retrieval.js";
import { loadTypeSafeApiKey } from "../../src/retrieval/secrets.js";
import { MAX_JEV_EVALUATE_COUNT } from "../../src/memory/categories.js";
import { TypeSafeError, TypeSafeRelevanceEvaluator } from "../../src/retrieval/typesafe.js";
import { fakeJev, gate, hit, searchResult } from "../retrieval/fixtures.js";

const unitScore = fc.double({ min: 0, max: 1, noNaN: true });
const isUnitScore = (value: unknown) => typeof value === "number" && value >= 0 && value <= 1;

describe("invariant 7: what Jev sees and returns", () => {
  it("Jev sees at most 90 candidates, in order, in batches of at most 30, and returns one score each", async () => {
    await fc.assert(fc.asyncProperty(fc.array(unitScore, { maxLength: 200 }), async (scores) => {
      const candidates = scores.map((_, index) => hit(`c-${index}`));
      const scoreOf = new Map(candidates.map((candidate, index) => [candidate.content, scores[index]]));
      const jev = fakeJev((context) => ({ type: "noul", noul: scoreOf.get(context) }));
      const evaluator = new TypeSafeRelevanceEvaluator({ apiKey: "test-key", fetcher: jev.fetcher });

      const returned = await evaluator.evaluate("query", candidates);

      const sent = Math.min(candidates.length, MAX_JEV_EVALUATE_COUNT);
      expect(jev.batches.every((batch) => batch.length > 0 && batch.length <= MAX_JEV_CANDIDATES)).toBe(true);
      expect(jev.batches.flat()).toEqual(candidates.slice(0, sent).map((candidate) => candidate.content));
      expect(returned).toEqual(scores.slice(0, sent));
    }));
  });

  it("any answer that is not a noul score in [0, 1] is a TypeSafeError, never a score", async () => {
    const badAnswer = fc.oneof(
      fc.jsonValue(),
      fc.record({ type: fc.constant("noul"), noul: fc.double().filter((value) => !isUnitScore(value)) }),
      fc.record({ type: fc.string(), noul: unitScore }),
    ).filter((answer) => !(typeof answer === "object" && answer !== null && "type" in answer
      && answer.type === "noul" && "noul" in answer && isUnitScore(answer.noul)));

    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 40 }), badAnswer, async (count, answer) => {
      const bad = `Memory c-${count - 1} is useful.`;
      const jev = fakeJev((context) => (context === bad ? answer : { type: "noul", noul: 0.9 }));
      const evaluator = new TypeSafeRelevanceEvaluator({ apiKey: "test-key", fetcher: jev.fetcher });
      const candidates = Array.from({ length: count }, (_, index) => hit(`c-${index}`));
      await expect(evaluator.evaluate("query", candidates)).rejects.toBeInstanceOf(TypeSafeError);
    }));
  });

  it("the gate keeps only scores above 0.5, within the hit and token budget, with the right message", async () => {
    const input = fc.record({
      scores: fc.array(unitScore, { maxLength: 120 }),
      tokens: fc.integer({ min: 1, max: 900 }),
      maxHits: fc.integer({ min: 1, max: MAX_HITS }),
    });
    await fc.assert(fc.asyncProperty(input, async ({ scores, tokens, maxHits }) => {
      const candidates = scores.map((_, index) => hit(`c-${index}`, { tokens }));
      const prepared = { ...searchResult(candidates), budget: { max_hits: maxHits, max_tokens: MAX_READ_TOKENS } };
      const evaluated = await gate(prepared, { evaluate: async (_query, sent) => scores.slice(0, sent.length) });
      const { hits, message, total_tokens: totalTokens, rejected_count: rejected } = evaluated.result;

      const passing = scores.slice(0, MAX_JEV_EVALUATE_COUNT).filter((score) => score > RELEVANCE_THRESHOLD);
      expect(evaluated.scores.size).toBe(Math.min(scores.length, MAX_JEV_EVALUATE_COUNT));
      expect(hits.length).toBeLessThanOrEqual(Math.min(maxHits, passing.length));
      expect(totalTokens).toBe(hits.length * tokens);
      expect(totalTokens).toBeLessThanOrEqual(MAX_READ_TOKENS);
      expect(hits.every((kept) => kept.relevance > RELEVANCE_THRESHOLD && kept.relevance <= 1)).toBe(true);
      expect(rejected).toBe(scores.length - passing.length);
      expect(message).toBe(hits.length === 0 ? NOT_RELEVANT_MESSAGE
        : scores.length > MAX_JEV_EVALUATE_COUNT ? TOO_LARGE_TO_EVALUATE_MESSAGE : undefined);
    }));
  });

  it("a score count that does not match the candidates falls back to local search", async () => {
    const local = searchResult([hit("local")]);
    const mismatch = fc.tuple(fc.integer({ min: 1, max: 100 }), fc.integer({ min: 0, max: 100 }))
      .filter(([candidates, scores]) => Math.min(candidates, MAX_JEV_EVALUATE_COUNT) !== scores);
    await fc.assert(fc.asyncProperty(mismatch, async ([candidates, scores]) => {
      const prepared = searchResult(Array.from({ length: candidates }, (_, index) => hit(`c-${index}`)));
      const outcome = await relevanceOutcome(() => prepared, () => local, {
        evaluate: async () => Array.from({ length: scores }, () => 0.9),
      });
      expect(outcome).toEqual({
        kind: "fallback",
        reason: "TypeSafe relevance evaluation returned the wrong number of scores.",
        result: local,
      });
    }));
  });
});

describe("retrieval invariants", () => {
  it("TYPESAFE_API_KEY, when set, is the key (trimmed) and the keychain is never read", async () => {
    const store = { get: () => Promise.reject(new Error("read")), set: () => Promise.reject(new Error("write")) };
    await fc.assert(fc.asyncProperty(fc.string(), async (key) => {
      await expect(loadTypeSafeApiKey({ env: { TYPESAFE_API_KEY: key }, store })).resolves.toEqual({ apiKey: key.trim() });
    }));
  });

  it("the rendered context lists every hit once, and says no matching memory exactly when there are none", () => {
    const outcome = fc.record({
      kind: fc.constantFrom("local" as const, "fallback" as const),
      count: fc.integer({ min: 0, max: 8 }),
      scope: fc.constantFrom("project" as const, "global" as const),
    });
    fc.assert(fc.property(outcome, ({ kind, count, scope }) => {
      const result = searchResult(Array.from({ length: count }, (_, index) => hit(`c-${index}`, { scope })));
      const text = renderMemoryContext(kind === "local" ? { kind, result } : { kind, reason: "down", result }, "/repo");
      expect(text.startsWith(`retrieval: small · eligible ${count}`)).toBe(true);
      expect(text.match(/\[last updated: /g) ?? []).toHaveLength(count);
      expect(text.endsWith(NOT_RELEVANT_MESSAGE)).toBe(count === 0);
      if (count > 0) expect(text).toContain(`project: ${scope === "global" ? "global" : "/repo"}]`);
    }));
  });
});
