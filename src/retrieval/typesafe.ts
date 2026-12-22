import { errorMessage } from "../lib/errors.js";
import { plainObject } from "../lib/json-config.js";
import { MAX_JEV_CANDIDATES, MAX_JEV_EVALUATE_COUNT } from "../memory/categories.js";
import type { SearchHit } from "../memory/engine.js";
import { loadTypeSafeApiKey } from "./secrets.js";

const DEFAULT_ENDPOINT = "https://api.typesafe.ai/v1/systemone";
/** @context-eng-locked Jev request deadline. Do not change unless the user asks. */
export const DEFAULT_JEV_TIMEOUT_MS = 10_000;

/** Scores how useful each candidate is for `query`: one score in [0, 1] per candidate, in order. */
export interface RelevanceEvaluator {
  available?(): boolean;
  evaluate(query: string, candidates: SearchHit[]): Promise<number[]>;
}

/** Says how likely a text is one statement, from 0 (no) to 1 (yes). */
export interface StatementJudge {
  available(): boolean;
  oneStatementProbability(content: string): Promise<number>;
}

/** A Jev failure that should fall back to the local path instead of failing the request. */
export class TypeSafeError extends Error {
  override name = "TypeSafeError";
}

interface TypeSafeOptions {
  apiKey?: string;
  fetcher?: typeof fetch;
  timeoutMs?: number | undefined;
}

export class TypeSafeRelevanceEvaluator implements RelevanceEvaluator, StatementJudge {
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

  async oneStatementProbability(content: string): Promise<number> {
    if (!this.available()) throw new TypeSafeError("TYPESAFE_API_KEY is not configured.");
    const [probability] = await this.ask("one-statement check", statementRequest(content), ["one_statement"]);
    return probability!;
  }

  private evaluateBatch(query: string, batch: SearchHit[]): Promise<number[]> {
    return this.ask("relevance evaluation", jevRequest(query, batch), batch.map((_, index) => `context_${index}`));
  }

  /** One request; the noul answer of each question id, in order. `task` names the request in errors. */
  private async ask(task: string, request: object, questionIds: readonly string[]): Promise<number[]> {
    const signal = AbortSignal.timeout(this.timeoutMs);
    try {
      const response = await this.fetcher(this.endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(request),
        signal,
      });
      if (!response.ok) {
        throw new TypeSafeError(`TypeSafe ${task} failed with HTTP ${response.status}.`);
      }
      const body: unknown = await response.json().catch((error: unknown) => {
        throw new TypeSafeError(`TypeSafe ${task} returned invalid JSON.`, { cause: error });
      });
      return nouls(task, body, questionIds);
    } catch (error) {
      if (signal.aborted) {
        throw new TypeSafeError(`TypeSafe ${task} timed out after ${this.timeoutMs}ms.`, { cause: error });
      }
      if (error instanceof TypeSafeError) throw error;
      throw new TypeSafeError(`TypeSafe ${task} failed: ${errorMessage(error)}`, { cause: error });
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

/** Jev sees only the text, never its category, labels or project. */
function statementRequest(content: string) {
  return {
    state: { memory: content },
    model: "jev-latest",
    questions: {
      one_statement: {
        type: "noul",
        instructions: "Is `memory` one statement: a single claim, rule, decision or fact, with at most its own reasons, details or examples?",
        criteria: {
          true: "Everything in the memory explains, limits or illustrates one main claim.",
          false: "The memory holds two or more claims that could change or be deleted separately, or it is a recap of several things.",
        },
      },
    },
  };
}

/** One number in [0, 1] per question id, or a TypeSafeError naming what is wrong. */
function nouls(task: string, body: unknown, questionIds: readonly string[]): number[] {
  const answers = plainObject(body) ? body.answers : undefined;
  if (!plainObject(answers)) throw new TypeSafeError(`TypeSafe ${task} returned an invalid response.`);
  return questionIds.map((id) => {
    const answer = answers[id];
    const score = plainObject(answer) && answer.type === "noul" ? answer.noul : undefined;
    // Written so NaN fails too.
    if (typeof score !== "number" || !(score >= 0 && score <= 1)) {
      throw new TypeSafeError(`TypeSafe ${task} omitted ${id}.`);
    }
    return score;
  });
}
