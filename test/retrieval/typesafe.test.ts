import { describe, expect, it } from "vitest";
import { DEFAULT_JEV_TIMEOUT_MS } from "../../src/constants/limits.js";
import { TypeSafeError, TypeSafeRelevanceEvaluator } from "../../src/retrieval/typesafe.js";
import { fakeJev, hit, hits, searchResult } from "./fixtures.js";

describe("TypeSafe relevance evaluator", () => {
  it("sends Jev only the agent prompt and context strings", async () => {
    let request: unknown;
    const jev = fakeJev();
    const evaluator = new TypeSafeRelevanceEvaluator({
      apiKey: "test-key",
      fetcher: (url, init) => {
        request = JSON.parse(String(init?.body));
        return jev.fetcher(url, init);
      },
    });
    const { query, hits: candidates } = searchResult([hit("above"), hit("boundary"), hit("below")]);

    await expect(evaluator.evaluate(query, candidates)).resolves.toEqual([0.9, 0.9, 0.9]);
    expect(request).toMatchObject({
      model: "jev-latest",
      state: {
        agent_prompt: "useful memory",
        contexts: ["Memory above is useful.", "Memory boundary is useful.", "Memory below is useful."],
      },
      questions: { context_0: { type: "noul" }, context_1: { type: "noul" }, context_2: { type: "noul" } },
    });
    expect(JSON.stringify(request)).not.toContain("importance");
    expect(JSON.stringify(request)).not.toContain("category");
  });

  it("reports whether an API key is configured", () => {
    expect(new TypeSafeRelevanceEvaluator({ apiKey: "" }).available()).toBe(false);
    expect(new TypeSafeRelevanceEvaluator({ apiKey: "x" }).available()).toBe(true);
  });

  it.each([
    { count: 31, batches: [1, 30], scores: 31 },
    { count: 90, batches: [30, 30, 30], scores: 90 },
    { count: 91, batches: [30, 30, 30], scores: 90 },
  ])("sends $count candidates as batches $batches and skips any past 90", async ({ count, batches, scores }) => {
    const jev = fakeJev();
    const evaluator = new TypeSafeRelevanceEvaluator({ apiKey: "test-key", fetcher: jev.fetcher });
    await expect(evaluator.evaluate("find every related memory", hits(count))).resolves.toHaveLength(scores);
    expect(jev.batches.map((batch) => batch.length).sort((a, b) => a - b)).toEqual(batches);
  });

  it.each([
    { name: "an HTTP error", response: () => new Response("{}", { status: 503 }), message: "failed with HTTP 503." },
    { name: "a non-JSON body", response: () => new Response("not json"), message: "returned invalid JSON." },
    { name: "a body without answers", response: () => Response.json({ result: [] }), message: "returned an invalid response." },
    {
      name: "a score above 1",
      response: () => Response.json({ answers: { context_0: { type: "noul", noul: 1.5 } } }),
      message: "omitted context_0.",
    },
  ])("turns $name into a TypeSafeError", async ({ response, message }) => {
    const evaluator = new TypeSafeRelevanceEvaluator({ apiKey: "test-key", fetcher: async () => response() });
    const evaluation = evaluator.evaluate("useful memory", [hit("one")]);
    await expect(evaluation).rejects.toBeInstanceOf(TypeSafeError);
    await expect(evaluation).rejects.toThrow(`TypeSafe relevance evaluation ${message}`);
  });

  it("aborts a Jev request after its configured deadline", async () => {
    const evaluator = new TypeSafeRelevanceEvaluator({
      apiKey: "test-key",
      timeoutMs: 5,
      fetcher: (_url, init) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      }),
    });

    await expect(evaluator.evaluate("useful memory", [hit("slow")])).rejects.toThrow(
      "TypeSafe relevance evaluation timed out after 5ms.",
    );
    expect(DEFAULT_JEV_TIMEOUT_MS).toBe(10_000);
  });

  it("asks for one statement with only the memory text, and rejects an answer that is not a probability", async () => {
    let request: unknown;
    let noul: unknown = 0.8;
    const evaluator = new TypeSafeRelevanceEvaluator({
      apiKey: "test-key",
      fetcher: async (_url, init) => {
        request = JSON.parse(String(init?.body));
        return Response.json({ answers: { one_statement: { type: "noul", noul } } });
      },
    });
    await expect(evaluator.oneStatementProbability("Use tabs.")).resolves.toBe(0.8);
    expect(request).toMatchObject({ model: "jev-latest", state: { memory: "Use tabs." }, questions: { one_statement: { type: "noul" } } });
    noul = 1.2;
    await expect(evaluator.oneStatementProbability("Use tabs.")).rejects.toThrow("one-statement check omitted one_statement");
  });
});
