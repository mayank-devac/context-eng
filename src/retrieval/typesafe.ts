import { errorMessage } from "../lib/errors.js";
import { plainObject } from "../lib/json-config.js";
import { MAX_JEV_BATCHES, MAX_JEV_CANDIDATES } from "../memory/categories.js";
import type { SearchHit } from "../memory/engine.js";
import { loadTypeSafeApiKey } from "./secrets.js";

const DEFAULT_ENDPOINT = "https://api.typesafe.ai/v1/systemone";
/** @context-eng-locked Jev request deadline. Do not change unless the user asks. */
export const DEFAULT_JEV_TIMEOUT_MS = 10_000;
/** Invariant 7: Jev sees at most this many candidates per search, in batches of MAX_JEV_CANDIDATES. */
export const MAX_JEV_EVALUATE_COUNT = MAX_JEV_CANDIDATES * MAX_JEV_BATCHES;

/** Scores how useful each candidate is for `query`: one score in [0, 1] per candidate, in order. */
export interface RelevanceEvaluator {
  available?(): boolean;
  evaluate(query: string, candidates: SearchHit[]): Promise<number[]>;
}

/** A Jev failure that should fall back to local search instead of failing the request. */
export class TypeSafeError extends Error {
  override name = "TypeSafeError";
}

interface TypeSafeOptions {
  apiKey?: string;
  fetcher?: typeof fetch;
  timeoutMs?: number | undefined;
}

export class TypeSafeRelevanceEvaluator implements RelevanceEvaluator {
  private readonly apiKey: string;
  private readonly endpoint: string;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;

  constructor({ apiKey, fetcher = fetch, timeoutMs = DEFAULT_JEV_TIMEOUT_MS }: TypeSafeOptions = {}) {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new TypeError("timeoutMs must be a positive finite number");
    }
    this.apiKey = apiKey?.trim() || process.env.TYPESAFE_API_KEY?.trim() || "";
    this.endpoint = process.env.TYPESAFE_API_URL?.trim() || DEFAULT_ENDPOINT;
    this.fetcher = fetcher;
    this.timeoutMs = Math.floor(timeoutMs);
  }

  available(): boolean {
    return this.apiKey !== "";
  }

  async evaluate(query: string, candidates: SearchHit[]): Promise<number[]> {
    if (candidates.length === 0) return [];
    if (!this.available()) throw new TypeSafeError("TYPESAFE_API_KEY is not configured.");
    const sent = candidates.slice(0, MAX_JEV_EVALUATE_COUNT);
    const batches = Array.from({ length: Math.ceil(sent.length / MAX_JEV_CANDIDATES) }, (_, index) =>
      sent.slice(index * MAX_JEV_CANDIDATES, (index + 1) * MAX_JEV_CANDIDATES));
    return (await Promise.all(batches.map((batch) => this.evaluateBatch(query, batch)))).flat();
  }

  private async evaluateBatch(query: string, batch: SearchHit[]): Promise<number[]> {
    const signal = AbortSignal.timeout(this.timeoutMs);
    try {
      const response = await this.fetcher(this.endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(jevRequest(query, batch)),
        signal,
      });
      if (!response.ok) {
        throw new TypeSafeError(`TypeSafe relevance evaluation failed with HTTP ${response.status}.`);
      }
      const body: unknown = await response.json().catch((error: unknown) => {
        throw new TypeSafeError("TypeSafe relevance evaluation returned invalid JSON.", { cause: error });
      });
      return jevScores(body, batch.length);
    } catch (error) {
      if (signal.aborted) {
        throw new TypeSafeError(`TypeSafe relevance evaluation timed out after ${this.timeoutMs}ms.`, { cause: error });
      }
      if (error instanceof TypeSafeError) throw error;
      throw new TypeSafeError(`TypeSafe relevance evaluation failed: ${errorMessage(error)}`, { cause: error });
    }
  }
}

/** The evaluator production uses. A keychain problem is printed and leaves search local; it never throws. */
export async function loadTypeSafeEvaluator(
  options: { keychainTimeoutMs?: number; jevTimeoutMs?: number } = {},
): Promise<TypeSafeRelevanceEvaluator> {
  const { apiKey, warning } = await loadTypeSafeApiKey({ timeoutMs: options.keychainTimeoutMs });
  if (warning) process.stderr.write(`${warning}\n`);
  return new TypeSafeRelevanceEvaluator({ apiKey, timeoutMs: options.jevTimeoutMs });
}

/** Jev only ever sees the prompt and the context strings, never ids, categories or importance. */
function jevRequest(query: string, batch: readonly SearchHit[]) {
  const question = (index: number) => ({
    type: "noul",
    instructions: [
      `Decide whether contexts[${index}] is directly useful for answering or completing agent_prompt.`,
      "Judge semantic usefulness, not merely shared words.",
    ],
    criteria: {
      true: "The context meaningfully helps complete the agent prompt.",
      false: "The context is unrelated, incidental, or too weak to help.",
    },
  });
  return {
    state: { agent_prompt: query, contexts: batch.map((hit) => hit.content) },
    model: "jev-latest",
    questions: Object.fromEntries(batch.map((_, index) => [`context_${index}`, question(index)])),
  };
}

/** Rule B4: exactly `count` scores, each in [0, 1], or a TypeSafeError naming what is wrong. */
function jevScores(body: unknown, count: number): number[] {
  const answers = plainObject(body) ? body.answers : undefined;
  if (!plainObject(answers)) throw new TypeSafeError("TypeSafe relevance evaluation returned an invalid response.");
  return Array.from({ length: count }, (_, index) => {
    const answer = answers[`context_${index}`];
    const score = plainObject(answer) && answer.type === "noul" ? answer.noul : undefined;
    // Written so NaN fails too.
    if (typeof score !== "number" || !(score >= 0 && score <= 1)) {
      throw new TypeSafeError(`TypeSafe relevance evaluation omitted context_${index}.`);
    }
    return score;
  });
}
