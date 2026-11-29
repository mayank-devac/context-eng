import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CreateInput } from "../../src/memory/engine.js";
import { renderSearchInspection, runSearchInspection } from "../../src/retrieval/inspect.js";
import { TypeSafeError, type RelevanceEvaluator } from "../../src/retrieval/typesafe.js";
import { openIsolatedEngine } from "../support/engine.js";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const TSX = path.join(REPO, "node_modules", "tsx", "dist", "cli.mjs");

let context: ReturnType<typeof openIsolatedEngine>;
beforeEach(() => {
  context = openIsolatedEngine();
});
afterEach(() => context.cleanup());

const remember = (content: string, extra: Partial<CreateInput> = {}) =>
  context.engine.create({ scope: "project", category: "decision", content, ...extra }).memory;
const pad = (count: number, text: string) => Array.from({ length: count }, (_, index) => remember(`${text} ${index}.`));

describe("search inspection", () => {
  it("shows every eligible memory, candidate context, and eligibility reasons", async () => {
    remember("Keep memory creation to one claim.", { category: "instruction", importance: 0.9 });
    remember("Store durable project context.");
    remember("Prefer concise memory output.", { category: "preference" });

    const report = await runSearchInspection(context.engine, { query: "memory creation rules", filters: { scope: "project" } });

    expect(report.result.retrieval.mode).toBe("small");
    expect(report.eligible).toHaveLength(2);
    expect(report.candidates).toHaveLength(2);
    expect(report.eligible.every((hit) => hit.staging === false)).toBe(true);
    expect(report.candidates.every((candidate) => candidate.channels.includes("all"))).toBe(true);
    expect(report.jev.status).toBe("not_requested");
    const rendered = renderSearchInspection(report);
    expect(rendered).toContain("ELIGIBLE MEMORIES (2)");
    expect(rendered).toContain("CANDIDATE CONTEXT SENT TO JEV (2)");
    expect(rendered).toContain("state: promoted");
    expect(rendered).toContain("why candidate: small mode sends every eligible memory to Jev");
  });

  it("shows every Jev score and the final kept IDs", async () => {
    const kept = remember("Keep memory creation to one claim.", { category: "instruction", importance: 0.9 });
    remember("Use SQLite for durable storage.");
    const evaluator: RelevanceEvaluator = {
      available: () => true,
      evaluate: async (_query, candidates) => candidates.map((candidate) => (candidate.id === kept.id ? 0.9 : 0.1)),
    };

    const report = await runSearchInspection(
      context.engine,
      { query: "memory creation rules", filters: { scope: "project" } },
      evaluator,
    );

    expect(report.jev.status).toBe("evaluated");
    expect(report.jev.evaluated_count).toBe(2);
    expect(report.jev.decisions.map((decision) => decision.decision).sort()).toEqual(["kept", "rejected"]);
    expect(report.jev.kept_ids).toEqual([kept.id]);
    expect(report.relevance?.hits.map((hit) => hit.id)).toEqual([kept.id]);
    expect(report.relevance?.hits[0]?.relevance).toBe(0.9);
    expect(report.relevance?.rejected_count).toBe(1);
    expect(renderSearchInspection(report)).toContain(`${kept.id} · kept · score 0.900`);
  });

  it("reports merge-time fts, label, and fill channels in large mode", async () => {
    const fts = remember("Keep the inspection lexical needle visible.");
    const labeled = remember("Keep exact diagnostic labels visible.", { topics: ["inspect-channel"] });
    pad(59, "Large padding row");

    const report = await runSearchInspection(context.engine, {
      query: "inspection lexical needle",
      categories: ["decision"],
      hints: { topics: ["inspect-channel"] },
    });

    expect(report.result.retrieval.mode).toBe("large");
    expect(report.candidates.find((candidate) => candidate.hit.id === fts.id)?.channels).toContain("fts");
    const labelCandidate = report.candidates.find((candidate) => candidate.hit.id === labeled.id);
    expect(labelCandidate?.channels).toContain("labels");
    expect(labelCandidate?.matchedLabels).toEqual(["topic:inspect-channel"]);
    expect(report.candidates.some((candidate) => candidate.channels.includes("fill"))).toBe(true);
    expect(renderSearchInspection(report)).toContain("exact hint labels matched: topic:inspect-channel");
  });

  it("reports the corrected typo channel in large mode", async () => {
    const target = remember("Keep memory retrieval dependable.");
    pad(60, "Unrelated inspection typo padding");

    const report = await runSearchInspection(context.engine, { query: "memroy", categories: ["decision"] });

    expect(report.corrected_query).toBe("memory");
    expect(report.candidates.find((candidate) => candidate.hit.id === target.id)?.channels).toEqual(
      expect.arrayContaining(["fts", "typo"]),
    );
  });

  it.each([
    {
      status: "unavailable",
      evaluator: { available: () => false, evaluate: async () => Promise.reject(new Error("should not evaluate")) },
    },
    {
      status: "failed",
      evaluator: { available: () => true, evaluate: async () => Promise.reject(new TypeSafeError("temporary Jev failure")) },
    },
  ])("uses local search when Jev is $status", async ({ status, evaluator }) => {
    const target = remember("Use SQLite fallback search.");

    const report = await runSearchInspection(context.engine, { query: "SQLite fallback", categories: ["decision"] }, evaluator);

    expect(report.jev.status).toBe(status);
    expect(report.jev.error).toBe(status === "failed" ? "temporary Jev failure" : undefined);
    expect(report.local_fallback?.hits.map((hit) => hit.id)).toContain(target.id);
    expect(renderSearchInspection(report)).toContain(`local fallback IDs: ${target.id}`);
  });

  it("accepts a validated SearchInput through the CLI --input flag", () => {
    remember("Keep CLI input inspection available.");
    const input = { query: "CLI input inspection", categories: ["decision"], filters: { scope: "project" } };

    const result = spawnSync(
      process.execPath,
      [TSX, path.join(REPO, "src", "cli", "inspect-cli.ts"), "--project", context.project, "--input", JSON.stringify(input), "--json"],
      { encoding: "utf8", env: { ...process.env, CONTEXT_ENG_HOME: context.home } },
    );

    expect(result.status, result.stderr).toBe(0);
    const report = JSON.parse(result.stdout) as { input: { query: string }; candidates: unknown[] };
    expect(report.input.query).toBe("CLI input inspection");
    expect(report.candidates).toHaveLength(1);
  });
});
