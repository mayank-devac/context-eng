import { MAX_MEMORY_TOKENS, ONE_STATEMENT_THRESHOLD, STATEMENT_CHECK_TOKENS } from "../constants/limits.js";
import { STATEMENT_CHECK_ENV } from "../constants/strings.js";
import { EngineError } from "../memory/search.js";
import { collapseWhitespace } from "../memory/text.js";
import { approxTokens } from "../memory/tokens.js";
import { TypeSafeError, type StatementJudge } from "./typesafe.js";

export type StatementCheck = "on" | "off";

/** Reads the user's switch. A misspelled value stops the server instead of silently sending text to Jev. */
export function readStatementCheck(env: NodeJS.ProcessEnv): StatementCheck {
  const value = env[STATEMENT_CHECK_ENV]?.trim().toLowerCase() || "on";
  if (value === "on" || value === "off") return value;
  throw new Error(`${STATEMENT_CHECK_ENV} must be on or off`);
}

/**
 * Throws NOT_ONE_STATEMENT when Jev says a long text holds several statements. Short texts are not
 * checked, too-long ones are the engine's to refuse, and without an answer from Jev the text passes.
 * `loadJudge` runs only when needed: loading the key can wait on the OS keychain.
 */
export async function requireOneStatement(
  raw: string,
  loadJudge: () => Promise<StatementJudge>,
  check: StatementCheck,
): Promise<void> {
  if (check === "off") return;
  const content = collapseWhitespace(raw);
  const tokens = approxTokens(content);
  if (tokens <= STATEMENT_CHECK_TOKENS || tokens > MAX_MEMORY_TOKENS) return;
  if (await mayBeOneStatement(await loadJudge(), content)) return;
  throw new EngineError(
    "NOT_ONE_STATEMENT",
    "content reads as more than one statement, so nothing was saved. " +
      `Save each statement as its own memory, or shorten it to at most ${STATEMENT_CHECK_TOKENS} tokens.`,
  );
}

async function mayBeOneStatement(judge: StatementJudge, content: string): Promise<boolean> {
  if (!judge.available()) return true;
  try {
    return await judge.oneStatementProbability(content) > ONE_STATEMENT_THRESHOLD;
  } catch (error) {
    if (!(error instanceof TypeSafeError)) throw error;
    process.stderr.write(`[context-eng] Jev unavailable; one-statement check skipped: ${error.message}\n`);
    return true;
  }
}
