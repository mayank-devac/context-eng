import type { Engine } from "../memory/engine.js";
import { MAX_JEV_EVALUATE_COUNT } from "../memory/categories.js";
import { round, type SearchCandidate, type SearchHit, type SearchInput, type SearchResult } from "../memory/search.js";
import { RELEVANCE_THRESHOLD, relevanceOutcome, type Evaluated, type RelevantSearchResult } from "./retrieval.js";
import type { RelevanceEvaluator } from "./typesafe.js";

export interface SearchInspectionCandidate extends SearchCandidate {
  position: number;
}

type JevDecision = { position: number; id: string; score?: number; decision: "kept" | "rejected" | "budgeted_out" | "not_evaluated" };

/** Printed as-is by `inspect:search --json`, so the field names and order are its output format. */
export interface SearchInspectionReport {
  input: SearchInput;
  result: SearchResult;
  eligible: SearchHit[];
  candidates: SearchInspectionCandidate[];
  corrected_query?: string;
  relevance?: RelevantSearchResult;
  jev: JevReport;
  local_fallback?: SearchResult;
}

interface JevReport {
  status: "not_requested" | "unavailable" | "evaluated" | "failed";
  evaluated_count: number;
  decisions: JevDecision[];
  kept_ids: string[];
  error?: string;
}

/** The production retrieval path with every step shown. No `evaluator` means Jev was not requested. */
export async function runSearchInspection(
  engine: Engine,
  input: SearchInput,
  evaluator?: RelevanceEvaluator,
): Promise<SearchInspectionReport> {
  const snapshot = engine.prepareSearchDebug(input);
  const candidates = snapshot.candidates.map((candidate, index) => ({ ...candidate, position: index + 1 }));
  const report = {
    input,
    result: snapshot.result,
    eligible: snapshot.eligible,
    candidates,
    ...(snapshot.correctedQuery === undefined ? {} : { corrected_query: snapshot.correctedQuery }),
  };
  if (!evaluator) return { ...report, jev: jevReport("not_requested", candidates) };

  const outcome = await relevanceOutcome(() => snapshot.result, () => engine.search(input), evaluator);
  switch (outcome.kind) {
    case "local":
      return { ...report, jev: jevReport("unavailable", candidates), local_fallback: outcome.result };
    case "fallback":
      return { ...report, jev: { ...jevReport("failed", candidates), error: outcome.reason }, local_fallback: outcome.result };
    case "evaluated":
      return { ...report, relevance: outcome.result, jev: jevReport("evaluated", candidates, outcome) };
  }
}

/** Jev's verdict per candidate; without an evaluated outcome every candidate is not_evaluated. */
function jevReport(
  status: JevReport["status"],
  candidates: readonly SearchInspectionCandidate[],
  evaluated?: Evaluated,
): JevReport {
  const keptIds = evaluated?.result.hits.map((hit) => hit.id) ?? [];
  const decisions = candidates.map(({ position, hit }): JevDecision => {
    const score = evaluated?.scores.get(hit.id);
    if (score === undefined) return { position, id: hit.id, decision: "not_evaluated" };
    const decision = score <= RELEVANCE_THRESHOLD ? "rejected" : keptIds.includes(hit.id) ? "kept" : "budgeted_out";
    return { position, id: hit.id, score: round(score), decision };
  });
  return { status, evaluated_count: evaluated?.scores.size ?? 0, decisions, kept_ids: keptIds };
}

export function renderSearchInspection(report: SearchInspectionReport): string {
  const { result, jev, relevance } = report;
  const lines = [
    "SEARCH INSPECTION",
    `query: ${report.input.query}`,
    `retrieval: ${result.retrieval.mode}`,
    `eligible: ${result.eligible_count}`,
    `eligible tokens: ${result.retrieval.eligible_tokens}`,
    `candidates: ${result.retrieval.candidate_count}`,
    `channels: ${result.retrieval.channels.join("+") || "none"}`,
  ];
  if (report.corrected_query) lines.push(`corrected query: ${report.corrected_query}`);

  lines.push("", `ELIGIBLE MEMORIES (${report.eligible.length})`);
  for (const [index, hit] of report.eligible.entries()) {
    lines.push(
      `[${index + 1}] ${hit.id} · ${hit.scope}/${hit.category} · importance ${hit.importance}`,
      `state: ${hit.staging ? "staging" : "promoted"} · tokens ${hit.tokens}`,
      `content: ${hit.content}`,
      "",
    );
  }

  lines.push(`CANDIDATE CONTEXT SENT TO JEV (${Math.min(report.candidates.length, MAX_JEV_EVALUATE_COUNT)})`);
  for (const candidate of report.candidates) {
    const sent = candidate.position <= MAX_JEV_EVALUATE_COUNT ? "sent" : "past Jev cap";
    lines.push(
      `[${candidate.position}] ${candidate.hit.id} · ${sent} · ${candidate.channels.join("+")}`,
      `why candidate: ${candidateReasons(candidate).join("; ")}`,
      `context: ${candidate.hit.content}`,
      "",
    );
  }

  lines.push(`JEV: ${jev.status} · evaluated ${jev.evaluated_count}`);
  if (jev.error) lines.push(`error: ${jev.error}`);
  if (relevance) {
    lines.push(`production rejected: ${relevance.rejected_count}`, `production tokens: ${relevance.total_tokens}`);
    if (relevance.message) lines.push(`production message: ${relevance.message}`);
  }
  for (const { position, id, decision, score } of jev.decisions) {
    lines.push(`[${position}] ${id} · ${decision} · score ${score === undefined ? "n/a" : score.toFixed(3)}`);
  }
  if (jev.kept_ids.length > 0) lines.push(`kept IDs: ${jev.kept_ids.join(", ")}`);
  if (report.local_fallback) {
    lines.push(`local fallback IDs: ${report.local_fallback.hits.map((hit) => hit.id).join(", ") || "none"}`);
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

function candidateReasons(candidate: SearchInspectionCandidate): string[] {
  const { channels, matchedLabels, hit } = candidate;
  return [
    channels.includes("all") && "small mode sends every eligible memory to Jev",
    channels.includes("fts") && "FTS5 matched the lexical query",
    matchedLabels.length > 0 && `exact hint labels matched: ${matchedLabels.join(", ")}`,
    channels.includes("typo") && "matched the one-pass corrected typo query",
    channels.includes("fill") && "filled an unused large-mode Jev slot by priority",
    candidate.categoryHintBoosted && `category hint boosted ${hit.category} before Jev`,
  ].filter((reason): reason is string => typeof reason === "string");
}
