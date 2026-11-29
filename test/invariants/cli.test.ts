import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { checkSpawnDepth, DEPTH_VARIABLE, MAX_DEPTH } from "../../src/cli/spawn-guard.js";
import {
  MAX_CONTEXT_TOKENS,
  planRecall,
  recallContext,
  renderRecallContext,
  type RecalledMemory,
} from "../../src/hosts/recall-hook.js";
import type { RecallHarness } from "../../src/hosts/specs.js";
import { approxTokens } from "../../src/memory/tokens.js";

const harness = fc.constantFrom<RecallHarness>("claude", "codex");
const memory = fc.record({
  content: fc.string({ minLength: 1, maxLength: 4_000 }),
  category: fc.constantFrom("decision", "mistake", "custom notes"),
  project: fc.constantFrom("global", "/repo"),
  updated: fc.constant("2026-11-29T00:00:00.000Z"),
}) satisfies fc.Arbitrary<RecalledMemory>;

describe("68f0049 / a1454e5: the spawn guard stops copies that start copies", () => {
  it("never lets a run start at or past MAX_DEPTH, for any CONTEXT_ENG_DEPTH value", () => {
    fc.assert(fc.property(fc.option(fc.string(), { nil: undefined }), (value) => {
      const check = checkSpawnDepth(value === undefined ? {} : { [DEPTH_VARIABLE]: value });
      if (check.ok) expect(Number(check.nextDepth)).toBeLessThanOrEqual(MAX_DEPTH);
      else expect(check.message).toContain("refusing to start");
    }));
  });

  it("refuses the copy nested MAX_DEPTH deep when each copy passes its depth on", () => {
    const env: NodeJS.ProcessEnv = {};
    for (let started = 0; started < MAX_DEPTH; started += 1) {
      const check = checkSpawnDepth(env);
      if (!check.ok) throw new Error(`copy ${started + 1} was refused too early`);
      env[DEPTH_VARIABLE] = check.nextDepth;
    }
    expect(checkSpawnDepth(env).ok).toBe(false);
  });
});

describe("77ef785: recall hook context budget", () => {
  it(`keeps every injected context at or under ${MAX_CONTEXT_TOKENS} tokens, for any memories`, () => {
    fc.assert(fc.property(fc.boolean(), fc.array(memory, { maxLength: 8 }), (manual, memories) => {
      const context = recallContext(manual, memories);
      expect(approxTokens(renderRecallContext(context))).toBeLessThanOrEqual(MAX_CONTEXT_TOKENS);
      if (memories.length > 0) expect(context.status).toBe("found");
    }));
  });

  it("shortens one oversized memory instead of dropping it", () => {
    fc.assert(fc.property(fc.string({ minLength: 1, maxLength: 20 }), (word) => {
      const content = `${word} `.repeat(20_000 / (word.length + 1) + 1);
      const context = recallContext(true, [{ content, category: "decision", project: "/repo", updated: "x" }]);
      if (context.status !== "found") throw new Error(`expected found, got ${context.status}`);
      expect(context.memories[0]!.content.endsWith(" …[truncated]")).toBe(true);
    }), { numRuns: 20 });
  });
});

describe("recall plan", () => {
  it("skips every event when recall is off, without reading it", () => {
    fc.assert(fc.property(harness, fc.anything(), (host, raw) => {
      expect(planRecall(raw, host, "off")).toEqual({ kind: "skip" });
    }));
  });

  it("turns `/recall <query>` (Claude) and `$recall <query>` (Codex) into a manual recall in any mode", () => {
    const query = fc.stringMatching(/^\S(?:.*\S)?$/).filter((text) => !/[\r\n]/.test(text));
    fc.assert(fc.property(harness, fc.constantFrom("manual", "automatic") as fc.Arbitrary<"manual" | "automatic">, query,
      (host, mode, text) => {
        const command = host === "claude" ? "/recall" : "$recall";
        const raw = { hook_event_name: "UserPromptSubmit", cwd: "/repo", prompt: `${command} ${text}` };
        expect(planRecall(raw, host, mode)).toEqual({ kind: "recall", manual: true, query: text, cwd: "/repo" });
      }));
  });
});
