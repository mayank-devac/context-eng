import { assertNever } from "../lib/errors.js";
import { MAX_TOKENS, STATEMENT_CHECK_TOKENS } from "../memory/categories.js";
import { EngineError } from "../memory/search.js";
import { collapseWhitespace } from "../memory/text.js";
import { approxTokens } from "../memory/tokens.js";
import { TypeSafeError, type StatementJudge } from "./typesafe.js";

/** Jev's yes-probability must be strictly above this for a long memory to count as one statement. */
export const ONE_STATEMENT_THRESHOLD = 0.5;

export const STATEMENT_CHECK_ENV = "CONTEXT_ENG_STATEMENT_CHECK";
export type StatementCheck = "on" | "off";

/** `not-asked` and `unavailable` leave the length limit as the only check. */
export type StatementVerdict =
  | { kind: "not-asked"; why: "short" | "too-long" | "turned-off" | "local-only" }
  | { kind: "one-statement" }
  | { kind: "several-statements" }
  | { kind: "unavailable"; reason: string };

/** Reads the user's switch. A misspelled value stops the server instead of silently sending text to Jev. */
export function readStatementCheck(env: NodeJS.ProcessEnv): StatementCheck {
  const value = env[STATEMENT_CHECK_ENV]?.trim().toLowerCase() ?? "";
  if (value === "" || value === "on") return "on";
  if (value === "off") return "off";
  throw new Error(`${STATEMENT_CHECK_ENV} must be on or off`);
}

/** `loadJudge` runs only when Jev is needed: loading the key can wait on the OS keychain. */
export async function judgeStatement(
  raw: string,
  loadJudge: () => Promise<StatementJudge>,
  check: StatementCheck,
): Promise<StatementVerdict> {
  if (check === "off") return { kind: "not-asked", why: "turned-off" };
  const content = collapseWhitespace(raw);
  const tokens = approxTokens(content);
  if (tokens <= STATEMENT_CHECK_TOKENS) return { kind: "not-asked", why: "short" };
  if (tokens > MAX_TOKENS) return { kind: "not-asked", why: "too-long" };
  const judge = await loadJudge();
  if (!judge.available()) return { kind: "not-asked", why: "local-only" };
  try {
    const yes = await judge.oneStatementProbability(content);
    return { kind: yes > ONE_STATEMENT_THRESHOLD ? "one-statement" : "several-statements" };
  } catch (error) {
    if (!(error instanceof TypeSafeError)) throw error;
    return { kind: "unavailable", reason: error.message };
  }
}

/** Throws NOT_ONE_STATEMENT when Jev says no. Without an answer from Jev the memory goes through. */
export async function requireOneStatement(
  content: string,
  loadJudge: () => Promise<StatementJudge>,
  check: StatementCheck,
): Promise<void> {
  const verdict = await judgeStatement(content, loadJudge, check);
  switch (verdict.kind) {
    case "not-asked":
    case "one-statement":
      return;
    case "unavailable":
      process.stderr.write(`[context-eng] Jev unavailable; one-statement check skipped: ${verdict.reason}\n`);
      return;
    case "several-statements":
      throw new EngineError(
        "NOT_ONE_STATEMENT",
        `content reads as more than one statement, so nothing was saved. Save each statement as its own memory, or shorten it to at most ${STATEMENT_CHECK_TOKENS} tokens.`,
      );
    default:
      return assertNever(verdict);
  }
}
