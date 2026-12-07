import { afterSkillCommand, parsePromptEvent, readHookInput, skillCommand } from "./prompt-event.js";
import type { RecallHarness } from "./specs.js";

// prompt-enhance: a manual UserPromptSubmit hook. A prompt that starts with the prompt-reframe
// skill's command gets context telling the model to reframe the draft and show it, not run it.
// Every other prompt passes through untouched. This runs on every prompt, so it loads no
// storage or installer code; installPromptReframe is in hook-install.ts.

/** The hook's name and what it does, as init and the README show them. */
export const PROMPT_ENHANCE_HOOK = {
  name: "prompt-enhance",
  description: "Rewrites the prompt you start with /prompt-reframe ($prompt-reframe in Codex) using expert terms and a checkable goal, then shows it to you instead of running it.",
} as const;

/** What one hook event asks for, decided without I/O. */
export type EnhancePlan =
  | { kind: "skip" }
  | { kind: "usage"; command: string }
  | { kind: "enhance"; draft: string };

export function planPromptEnhance(raw: unknown, harness: RecallHarness): EnhancePlan {
  const event = parsePromptEvent(raw);
  if (event.kind === "other") return { kind: "skip" };
  const draft = afterSkillCommand(event.text, harness, "prompt-reframe");
  if (draft === undefined) return { kind: "skip" };
  return draft ? { kind: "enhance", draft } : { kind: "usage", command: skillCommand(harness, "prompt-reframe") };
}

/** The context the model sees. The draft is JSON with every `<` escaped, so it cannot close the block. */
function enhanceContext(plan: Exclude<EnhancePlan, { kind: "skip" }>): string {
  const head = `[context-eng ${PROMPT_ENHANCE_HOOK.name}]`;
  switch (plan.kind) {
    case "usage":
      return `${head} Usage: ${plan.command} <rough prompt>. Show this usage and wait.`;
    case "enhance":
      return [
        `${head} The user asked to enhance the draft prompt below, not to run it.`,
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
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: enhanceContext(plan) } });
}

/** Never fails the prompt: bad input is logged by error name only, since a parse message can quote the prompt. */
export async function runPromptEnhanceHook(harness: RecallHarness): Promise<void> {
  try {
    const output = promptEnhanceHook(await readHookInput(), harness);
    if (output) await new Promise<void>((resolve) => process.stdout.write(`${output}\n`, () => resolve()));
  } catch (error) {
    const name = error instanceof Error ? error.name : "UnknownError";
    process.stderr.write(`[context-eng] Invalid or failed ${PROMPT_ENHANCE_HOOK.name} hook (${name}); prompt passed through.\n`);
  }
}
