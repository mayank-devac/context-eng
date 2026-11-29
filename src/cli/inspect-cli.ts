#!/usr/bin/env node
import { parseArgs } from "node:util";
import { errorMessage } from "../lib/errors.js";
import { plainObject } from "../lib/json-config.js";
import { Engine, EngineError, type SearchInput } from "../memory/engine.js";
import { renderSearchInspection, runSearchInspection } from "../retrieval/inspect.js";
import { loadTypeSafeEvaluator } from "../retrieval/typesafe.js";

const USAGE = `Usage:
  npm run inspect:search -- --project <path> --query <text> [--scope project|global|both] [--jev] [--json]
  npm run inspect:search -- --project <path> --input '<SearchInput JSON>' [--jev] [--json]

Examples:
  npm run inspect:search -- --project . --query "memory create rules" --scope project
  npm run inspect:search -- --project . --input '{"query":"memory rules","filters":{"scope":"project"}}' --jev

The script never reads .env itself. --jev uses TYPESAFE_API_KEY when set, otherwise the OS keychain entry saved by context-eng init. TYPESAFE_API_URL still comes from the environment.
`;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      project: { type: "string", default: "." },
      query: { type: "string" },
      scope: { type: "string" },
      input: { type: "string" },
      jev: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
  });
  if (values.help) {
    process.stdout.write(USAGE);
    return;
  }
  const input = searchInput(values);
  const engine = new Engine({ projectPath: values.project ?? "." });
  try {
    const report = await runSearchInspection(engine, input, values.jev ? await loadTypeSafeEvaluator() : undefined);
    process.stdout.write(values.json ? `${JSON.stringify(report, null, 2)}\n` : renderSearchInspection(report));
  } finally {
    engine.close();
  }
}

/** Rule B4: the flags become one SearchInput, or the run stops before any storage is opened. */
function searchInput(values: { input?: string; query?: string; scope?: string }): SearchInput {
  const { input, query, scope } = values;
  if (input !== undefined && query !== undefined) throw new Error("use either --input or --query, not both");
  if (input !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(input);
    } catch (error) {
      throw new Error(`--input must be valid JSON: ${errorMessage(error)}`, { cause: error });
    }
    if (!plainObject(parsed) || typeof parsed.query !== "string" || parsed.query.trim() === "") {
      throw new Error("--input.query must be a non-empty string");
    }
    // normalizeSearch validates every other field, as it does for library callers.
    return parsed as unknown as SearchInput;
  }
  if (query === undefined || query.trim() === "") throw new Error("--query is required when --input is omitted");
  if (scope === undefined) return { query };
  if (scope !== "project" && scope !== "global" && scope !== "both") {
    throw new Error("--scope must be project, global, or both");
  }
  return { query, filters: { scope } };
}

main().catch((error: unknown) => {
  const message = error instanceof EngineError ? `${error.code}: ${error.message}` : errorMessage(error);
  process.stderr.write(`${message}\n\n${USAGE}`);
  process.exitCode = 1;
});
