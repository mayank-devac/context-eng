import { PROMPT_ENHANCE_OWNER_FLAG, PROMPT_REFRAME_OWNER } from "../constants/strings.js";
import { readOptional } from "../lib/fs.js";
import {
  hasCommandHook,
  hookCommand,
  hookConfigPath,
  mergeCommandHookConfig,
  refuseDuplicateHook,
  skillFiles,
  type HarnessScope,
  type HookRuntime,
} from "./hook-install.js";
import { installOwnedFiles, scopeBase } from "./owned-files.js";

// The prompt-reframe skill plus its manual prompt-enhance hook (see prompt-enhance.ts), for
// Claude Code and Codex. OpenCode gets a /prompt-reframe command instead (opencode.ts).

export interface PromptReframeInstallOptions extends HarnessScope { enabled: boolean; runtime?: HookRuntime }

export function promptEnhanceCommand(options: PromptReframeInstallOptions): string {
  // The hook reads only the prompt, so it needs no project: both scopes run the same command.
  return hookCommand(options.runtime, ["prompt-enhance", "--harness", options.harness], PROMPT_ENHANCE_OWNER_FLAG);
}

/** Installs (or with enabled false, removes) the prompt-reframe skill and its prompt-enhance hook. */
export function installPromptReframe(options: PromptReframeInstallOptions): string[] {
  const base = scopeBase(options, "prompt-reframe");
  const config = hookConfigPath(options);
  const existing = readOptional(config);
  const command = options.enabled ? promptEnhanceCommand(options) : undefined;
  // Turning it off never creates or reformats a config that has no prompt-enhance hook.
  const next = options.enabled || hasCommandHook(existing, "UserPromptSubmit", PROMPT_ENHANCE_OWNER_FLAG)
    ? mergeCommandHookConfig(existing, command, "UserPromptSubmit", PROMPT_ENHANCE_OWNER_FLAG)
    : undefined;
  if (options.enabled) refuseDuplicateHook(options, config, PROMPT_ENHANCE_OWNER_FLAG, "The prompt-enhance hook", "reframing every prompt twice");
  return installOwnedFiles({
    enabled: options.enabled, owner: PROMPT_REFRAME_OWNER, what: "prompt-reframe skill", label: "Prompt-reframe skill and hook",
    files: skillFiles(options.harness, base, "prompt-reframe", (template) => template),
    config: next !== undefined && next !== existing ? { file: config, content: next } : undefined,
  }, options.fileOps);
}
