import { isAbsolute } from "node:path";
import { MAX_HOOK_INPUT_BYTES } from "../constants/limits.js";
import { plainObject } from "../lib/json-config.js";
import type { RecallHarness } from "./specs.js";

// What both prompt hooks (recall, prompt-enhance) share: reading one hook event, checking
// its shape, and spotting a skill command at the start of the prompt.


/** The skills a prompt hook answers to. A closed set of [a-z-] names, so they are safe inside a RegExp. */
export type HookSkill = "recall" | "prompt-reframe";

/** One hook event: a submitted prompt (trimmed), or any other event, which hooks ignore. */
type PromptEvent = { kind: "other" } | { kind: "prompt"; cwd: string; text: string };

/** Malformed input throws; the hook's I/O shell turns that into a pass-through. */
export function parsePromptEvent(raw: unknown): PromptEvent {
  if (!plainObject(raw)) throw new Error("hook input must be a JSON object");
  if (raw.hook_event_name !== "UserPromptSubmit") return { kind: "other" };
  const { cwd, prompt } = raw;
  if (typeof cwd !== "string" || !isAbsolute(cwd) || typeof prompt !== "string") {
    throw new Error("UserPromptSubmit requires an absolute cwd and a prompt string");
  }
  return { kind: "prompt", cwd, text: prompt.trim() };
}

/** How the user types a skill: `/skill` in Claude Code, `$skill` in Codex. */
export function skillCommand(harness: RecallHarness, skill: HookSkill): string {
  return `${harness === "claude" ? "/" : "$"}${skill}`;
}

/**
 * The text after the skill command when `text` starts with it (`""` when nothing follows),
 * else undefined. Codex may also send a selected skill as a link: `[$skill](path)`.
 */
export function afterSkillCommand(text: string, harness: RecallHarness, skill: HookSkill): string | undefined {
  const prefix = harness === "claude"
    ? new RegExp(`^/${skill}(?=\\s|$)`)
    : new RegExp(`^(?:\\$${skill}|\\[\\$?${skill}\\]\\([^\\r\\n)]+\\))(?=\\s|$)`);
  const match = prefix.exec(text);
  return match ? text.slice(match[0].length).trim() : undefined;
}

/** Reads one hook event from stdin as JSON, refusing more than 1 MiB. */
export async function readHookInput(): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    bytes += buffer.length;
    if (bytes > MAX_HOOK_INPUT_BYTES) throw new Error("hook input exceeds 1 MiB");
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}
