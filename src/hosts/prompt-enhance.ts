import { isAbsolute } from "node:path";
import { plainObject } from "../lib/json-config.js";
import { readHookInput } from "./hook-input.js";
import type { RecallHarness } from "./specs.js";

// prompt-enhance: a manual UserPromptSubmit hook. When the user starts a prompt with the
// prompt-reframe skill's command, it tells the model to reframe the draft with that skill and
// show the rewrite instead of doing the task. Every other prompt passes through untouched.
// This file runs on every prompt, so it loads no storage or installer code (see prompt-reframe.ts).

/** What the hook shows the user, by name, in init and the README. */
export const PROMPT_ENHANCE_HOOK = {
  name: "prompt-enhance",
  description: "Rewrites the prompt you start with /prompt-reframe ($prompt-reframe in Codex) using expert terms and a checkable goal, then shows it to you instead of running it.",
} as const;

/** How each host spells the skill command at the start of a prompt. */
const COMMAND: Record<RecallHarness, { command: string; prefix: RegExp }> = {
  claude: { command: "/prompt-reframe", prefix: /^\/(?:context-eng:)?prompt-reframe(?=\s|$)/ },
  codex: { command: "$prompt-reframe", prefix: /^(?:\$prompt-reframe|\[\$?prompt-reframe\]\([^\r\n)]+\))(?=\s|$)/ },
};

/** What one hook event asks for, decided without I/O. */
export type EnhancePlan =
  | { kind: "skip" }
  | { kind: "usage"; command: string }
  | { kind: "enhance"; draft: string };

/** Anything but a well-formed object throws; other hook events and prompts without the command are skipped. */
export function planPromptEnhance(raw: unknown, harness: RecallHarness): EnhancePlan {
  if (!plainObject(raw)) throw new Error("hook input must be a JSON object");
  if (raw.hook_event_name !== "UserPromptSubmit") return { kind: "skip" };
  const { cwd, prompt } = raw;
  if (typeof cwd !== "string" || !isAbsolute(cwd) || typeof prompt !== "string") {
    throw new Error("UserPromptSubmit requires an absolute cwd and a prompt string");
  }
  const text = prompt.trim();
  const { command, prefix } = COMMAND[harness];
  const match = prefix.exec(text);
  if (!match) return { kind: "skip" };
  const draft = text.slice(match[0].length).trim();
  return draft ? { kind: "enhance", draft } : { kind: "usage", command };
}

/** The context the model sees. The draft is JSON with `<` escaped so it cannot close the block. */
export function renderEnhanceContext(plan: Exclude<EnhancePlan, { kind: "skip" }>): string {
  switch (plan.kind) {
    case "usage":
      return `[context-eng ${PROMPT_ENHANCE_HOOK.name}] Usage: ${plan.command} <rough prompt>. Show this usage and wait.`;
    case "enhance":
      return [
        `[context-eng ${PROMPT_ENHANCE_HOOK.name}] The user asked to enhance the draft prompt below, not to run it.`,
        "Use the prompt-reframe skill on the draft and show the user the reframed prompt.",
        "Then stop: do not carry out the task the draft describes, run commands, or edit files.",
        `<context_eng_prompt_enhance>\n${JSON.stringify({ draft: plan.draft }, null, 2).replaceAll("<", "\\u003c")}\n</context_eng_prompt_enhance>`,
      ].join("\n");
  }
}

/** The hook's stdout for one event; "" means print nothing. */
export function promptEnhanceHook(raw: unknown, harness: RecallHarness): string {
  const plan = planPromptEnhance(raw, harness);
  if (plan.kind === "skip") return "";
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: renderEnhanceContext(plan) },
  });
}

export async function runPromptEnhanceHook(harness: RecallHarness): Promise<void> {
  try {
    const output = promptEnhanceHook(await readHookInput(), harness);
    if (output) await new Promise<void>((resolve) => process.stdout.write(`${output}\n`, () => resolve()));
  } catch (error) {
    // Only the error name: a JSON parse message can quote the user's prompt.
    const name = error instanceof Error ? error.name : "UnknownError";
    process.stderr.write(`[context-eng] Invalid or failed ${PROMPT_ENHANCE_HOOK.name} hook (${name}); prompt passed through.\n`);
  }
}
