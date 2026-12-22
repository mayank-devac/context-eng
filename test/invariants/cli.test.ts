import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MAX_CONTEXT_TOKENS } from "../../src/constants/limits.js";
import { parseCommand } from "../../src/cli/commands.js";
import { checkSpawnDepth, DEPTH_VARIABLE, MAX_DEPTH } from "../../src/cli/spawn-guard.js";
import { planPromptEnhance, promptEnhanceHook } from "../../src/hosts/prompt-enhance.js";
import { afterSkillCommand, skillCommand, type HookSkill } from "../../src/hosts/prompt-event.js";
import {
  planRecall,
  recallContext,
  renderRecallContext,
  type RecalledMemory,
  type RecallMode,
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

describe("prompt hooks: skill commands", () => {
  const skill = fc.constantFrom<HookSkill>("recall", "prompt-reframe");
  const event = (prompt: string) => ({ hook_event_name: "UserPromptSubmit", cwd: "/repo", prompt });

  it("reads back exactly the trimmed text after `/skill` or `$skill`, for any text", () => {
    fc.assert(fc.property(harness, skill, fc.string(), (host, name, text) => {
      expect(afterSkillCommand(`${skillCommand(host, name)} ${text}`, host, name)).toBe(text.trim());
    }));
  });

  // Random strings almost never start with a command, so most prompts get one of these near-miss prefixes.
  const prefix = fc.constantFrom("/prompt-reframe", "$prompt-reframe", "/prompt-reframer", "/prompt-refram", " \t/prompt-reframe",
    "[$prompt-reframe](/s/SKILL.md)", "[prompt-reframe](x)", "[$prompt-reframe]()", "/context-eng:prompt-reframe", "/recall", "");
  const prompt = fc.tuple(prefix, fc.constantFrom("", " ", "\n", "x", " x", " y"), fc.string()).map((parts) => parts.join(""));

  it("never fires prompt-enhance unless the prompt starts with the host's command as a whole word", () => {
    fc.assert(fc.property(harness, fc.oneof(prompt, fc.string()), (host, prompt) => {
      const text = prompt.trim();
      const command = skillCommand(host, "prompt-reframe");
      const invoked = text === command || (text.startsWith(command) && /^\s/.test(text.slice(command.length))) ||
        (host === "codex" && /^\[\$?prompt-reframe\]\([^\r\n)]+\)(?:\s|$)/.test(text));
      expect(planPromptEnhance(event(prompt), host).kind === "skip").toBe(!invoked);
    }));
  });

  it("keeps any draft inside its context block: the closing tag appears exactly once, at the end", () => {
    fc.assert(fc.property(harness, fc.string({ minLength: 1 }), (host, draft) => {
      fc.pre(draft.trim() !== "");
      const output = promptEnhanceHook(event(`${skillCommand(host, "prompt-reframe")} ${draft}`), host);
      const context = (JSON.parse(output) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
      expect(context.split("</context_eng_prompt_enhance>")).toHaveLength(2);
      expect(context.endsWith("</context_eng_prompt_enhance>")).toBe(true);
    }));
  });

  // The bug class behind the counterexample below: one hook acting on a prompt that invokes another skill.
  // Every invocation form, every skill name (ours or not), every host, every mode, and any text after it.
  const skillName = fc.stringMatching(/^[a-z][a-z-]{0,20}$/);
  // Codex may send a selected skill as `[$skill](path)` or `[skill](path)`; Claude has only `/skill`.
  type Form = "command" | "link" | "bare-link";
  const forms = fc.constantFrom<Form>("command", "link", "bare-link");
  const invoke = (host: RecallHarness, name: string, form: Form, rest: string) => {
    if (host === "claude" || form === "command") return `${host === "claude" ? "/" : "$"}${name} ${rest}`;
    return `[${form === "link" ? "$" : ""}${name}](/s/${name}/SKILL.md) ${rest}`;
  };

  it("no prompt hook acts on a prompt that invokes a different skill, in any form, host or mode", () => {
    fc.assert(fc.property(harness, skillName, forms, fc.string(),
      fc.constantFrom<RecallMode>("manual", "automatic"), (host, name, form, rest, mode) => {
        const raw = event(invoke(host, name, form, rest));
        if (name !== "recall") expect(planRecall(raw, host, mode)).toEqual({ kind: "skip" });
        if (name !== "prompt-reframe") expect(planPromptEnhance(raw, host)).toEqual({ kind: "skip" });
      }));
  });

  it("each prompt hook acts on its own skill's invocation, in every form", () => {
    fc.assert(fc.property(harness, skill, forms, fc.string(), (host, name, form, rest) => {
      const raw = event(invoke(host, name, form, rest));
      const plan = name === "recall" ? planRecall(raw, host, "manual") : planPromptEnhance(raw, host);
      expect(plan.kind).not.toBe("skip");
    }));
  });

  it("counterexample: automatic recall skipped `$skill` but searched memory for Codex's `[$skill](path)` link form", () => {
    for (const name of ["prompt-reframe", "postsession", "any-skill"]) {
      const raw = event(`[$${name}](/home/u/.agents/skills/${name}/SKILL.md) make search feel faster`);
      expect(planRecall(raw, "codex", "automatic")).toEqual({ kind: "skip" });
    }
  });

  it("counterexample: automatic recall still searched memory for the link without its `$`: `[skill](path)`", () => {
    expect(planRecall(event("[a](/s/a/SKILL.md) !"), "codex", "automatic")).toEqual({ kind: "skip" });
    expect(planRecall(event("[prompt-reframe](/s/SKILL.md) fix my login page"), "codex", "automatic")).toEqual({ kind: "skip" });
  });
});

describe("init hook setup flags", () => {
  const SETUPS = ["--recall manual", "--postsession manual", "--prompt-reframe manual"];

  it("refuses any two setup flags together, in either order, with one message", () => {
    fc.assert(fc.property(fc.subarray(SETUPS, { minLength: 2 }), fc.boolean(), (flags, reversed) => {
      const ordered = reversed ? [...flags].reverse() : flags;
      expect(() => parseCommand(["init", ...ordered.join(" ").split(" ")]))
        .toThrow("Configure recall, postsession, and prompt-reframe separately");
    }));
  });
});
