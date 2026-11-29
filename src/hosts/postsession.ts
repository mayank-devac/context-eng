import { readFileSync } from "node:fs";
import { POSTSESSION_OWNER, POSTSESSION_OWNER_FLAG } from "../constants/strings.js";
import { readOptional } from "../lib/fs.js";
import { promptPath } from "../lib/package-root.js";
import { hasCommandHook, hookConfigPath, mergeCommandHookConfig, skillFiles } from "./hook-install.js";
import { installOwnedFiles, type ScopeOptions, scopeBase } from "./owned-files.js";
import type { RecallHarness } from "./recall-hook.js";
import { HOST_SPECS } from "./specs.js";

/** Fills `{{key}}` placeholders literally; a replacer function keeps `$&`, `$$` and friends in values intact. */
export function fillTemplate(text: string, values: Record<string, string>): string {
  return text.replace(/\{\{(\w+)\}\}/g, (match, key: string) => values[key] ?? match);
}

/** The shared postsession instructions every host's template embeds as `{{instructions}}`. */
export function postsessionInstructions(): string {
  return readFileSync(promptPath("postsession.md"), "utf8").trim();
}

export function parsePostsessionMode(value: string): boolean {
  if (value !== "manual" && value !== "on" && value !== "off") throw new Error("postsession must be manual or off (on is a deprecated alias for manual)");
  return value !== "off";
}

/** Old installed Stop commands must never block, even before deliberate migration. */
export function postsessionHook(): Record<string, unknown> {
  return {};
}

export async function runPostsessionHook(): Promise<void> {
  process.stdout.write(`${JSON.stringify(postsessionHook())}\n`);
}

export interface PostsessionInstallOptions extends ScopeOptions { harness: RecallHarness; enabled: boolean }

function projectBinding({ harness, scope }: PostsessionInstallOptions): string {
  return scope === "project"
    ? `Resolve projectPath from this installed skill's location: <root>/${HOST_SPECS[harness].memory.skills}/postsession/SKILL.md belongs to <root>. Use that absolute root for every project-scoped memory tool, even from a nested working directory. Do not use the current directory or another project's binding. If the skill's project root is unclear or is not the current project, stop and report the mismatch before writing.`
    : "Resolve the current project root from the conversation and workspace. Pass that absolute projectPath to every project-scoped memory tool. If the correct root is unclear, ask before writing; never reuse another project's binding.";
}

/** Installs the manual postsession skill and removes any legacy owned Stop hook, leaving other config untouched. */
export function installPostsessionHook(options: PostsessionInstallOptions): string[] {
  const base = scopeBase(options, "postsession");
  const config = hookConfigPath(options);
  const existing = readOptional(config);
  // Validates the config before any skill changes, but never creates or reformats a config without a legacy hook.
  const legacy = hasCommandHook(existing, "Stop", POSTSESSION_OWNER_FLAG);
  const values = () => ({ instructions: postsessionInstructions(), project_binding: projectBinding(options) });
  return installOwnedFiles({
    enabled: options.enabled, owner: POSTSESSION_OWNER, what: "postsession skill", label: "Postsession skill",
    files: skillFiles(options.harness, base, "postsession", (template) => fillTemplate(template, values())),
    config: legacy ? { file: config, content: mergeCommandHookConfig(existing, undefined, "Stop", POSTSESSION_OWNER_FLAG) } : undefined,
  }, options.fileOps);
}
