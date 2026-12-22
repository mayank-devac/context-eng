import path from "node:path";
import { HOOK_TIMEOUT_SECONDS } from "../constants/limits.js";
import { PROMPT_ENHANCE_OWNER_FLAG, PROMPT_REFRAME_OWNER, RECALL_OWNER, RECALL_OWNER_FLAG } from "../constants/strings.js";
import { errorMessage } from "../lib/errors.js";
import { isFile, readOptional } from "../lib/fs.js";
import { type JsonObject, parseJsonObject, plainObject, toJson } from "../lib/json-config.js";
import { packageRoot, readPrompt } from "../lib/package-root.js";
import { resolveProjectPath } from "../memory/paths.js";
import { installOwnedFiles, type ScopeOptions, scopeBase } from "./owned-files.js";
import type { HookSkill } from "./prompt-event.js";
import type { RecallMode } from "./recall-hook.js";
import { HOST_SPECS, type RecallHarness } from "./specs.js";

// Recall and prompt-enhance are each a prompt hook plus a skill in Claude Code and Codex.
// The hook-config helpers are shared with postsession, which only removes a legacy Stop hook.

export interface HookRuntime { nodePath: string; entryPath: string; loader?: string }
type HarnessScope = ScopeOptions & { harness: RecallHarness };
/** `runtime` is a test seam; installs use the running node and entry file. */
interface PromptHookInstallOptions extends HarnessScope { enabled: boolean; runtime?: HookRuntime }
export interface RecallInstallOptions extends HarnessScope { mode: RecallMode; local?: boolean; runtime?: HookRuntime }
type HookEvent = "UserPromptSubmit" | "Stop";

function object(value: unknown, label: string): JsonObject {
  if (!plainObject(value)) throw new Error(`${label} must be a JSON object; left unchanged`);
  return value;
}

function parseHookConfig(text: string): JsonObject {
  try {
    return parseJsonObject(text, "Hook configuration");
  } catch (error) {
    throw new Error(`${errorMessage(error)}; left unchanged`, { cause: error });
  }
}

/** Parses a host hook config, refusing any shape it could not edit without losing the user's settings. */
function hookConfig(existing: string | null, eventName: HookEvent) {
  const root = existing === null ? {} : parseHookConfig(existing);
  const hooks = root.hooks === undefined ? {} : object(root.hooks, "hooks");
  const event = hooks[eventName] === undefined ? [] : hooks[eventName];
  if (!Array.isArray(event)) throw new Error(`${eventName} must be an array; left unchanged`);
  const groups = event.map((value: unknown) => {
    const group = object(value, "Hook matcher group");
    if (!Array.isArray(group.hooks)) throw new Error("Hook handlers must be an array; left unchanged");
    return { ...group, hooks: group.hooks.map((handler: unknown) => object(handler, "Hook handler")) };
  });
  return { root, hooks, groups };
}

/** Owned if the owner flag appears as its own unquoted word, so user suffixes like `2>/dev/null` keep ownership. */
function ownedHandler(handler: JsonObject, ownerFlag: string): boolean {
  return typeof handler.command === "string" && handler.command.replace(/'[^']*'/g, "''").split(/\s+/).includes(ownerFlag);
}

export function hasCommandHook(existing: string | null, eventName: HookEvent, ownerFlag: string): boolean {
  return hookConfig(existing, eventName).groups.some((group) => group.hooks.some((handler) => ownedHandler(handler, ownerFlag)));
}

/** Drops our handlers for the event, then adds `command` (if given) as one new group; everything else is kept. */
export function mergeCommandHookConfig(existing: string | null, command: string | undefined, eventName: HookEvent, ownerFlag: string): string {
  const { root, hooks, groups } = hookConfig(existing, eventName);
  const kept = groups.flatMap((group) => {
    const handlers = group.hooks.filter((handler) => !ownedHandler(handler, ownerFlag));
    if (handlers.length === group.hooks.length) return [group];
    return handlers.length ? [{ ...group, hooks: handlers }] : [];
  });
  if (command !== undefined) kept.push({ hooks: [{ type: "command", command, timeout: HOOK_TIMEOUT_SECONDS }] });
  const nextHooks: JsonObject = { ...hooks, [eventName]: kept };
  if (kept.length === 0) delete nextHooks[eventName];
  const next: JsonObject = { ...root, hooks: nextHooks };
  if (Object.keys(nextHooks).length === 0) delete next.hooks;
  return toJson(next);
}

export function currentHookRuntime(): HookRuntime {
  const source = import.meta.url.endsWith(".ts");
  return {
    nodePath: process.execPath,
    entryPath: path.join(packageRoot(), source ? "src/cli-entry.ts" : "dist/cli-entry.js"),
    ...(source ? { loader: import.meta.resolve("tsx") } : {}),
  };
}

export function validateHookRuntime(runtime: HookRuntime): void {
  if (process.platform === "win32") throw new Error("Hook installation currently supports macOS and Linux");
  validateDurableRuntime(runtime);
}

// The runtime is an installed node + entry file, not a temporary npx/dlx cache.
// Works on every platform: the MCP launch passes these paths as separate
// arguments, so it needs none of the POSIX shell quoting that hooks rely on.
export function validateDurableRuntime(runtime: HookRuntime): void {
  if ([runtime.entryPath, runtime.nodePath, runtime.loader ?? ""].some((value) => /[/\\](?:_npx|dlx)[/\\]/.test(value))) {
    throw new Error("The current runtime is in a temporary package cache. Install context-eng globally, then rerun hook setup.");
  }
  for (const file of [runtime.nodePath, runtime.entryPath]) {
    if (!path.isAbsolute(file) || !isFile(file)) throw new Error(`Hooks need a durable, existing runtime file: ${file}`);
  }
}

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\"'\"'")}'`;

/** The hook's shell command: every word single-quoted, then the bare owner flag that marks it as ours. */
function hookCommand(runtime: HookRuntime, args: readonly string[], ownerFlag: string): string {
  validateHookRuntime(runtime);
  const words = [runtime.nodePath, ...(runtime.loader ? ["--import", runtime.loader] : []), runtime.entryPath, ...args];
  return `${words.map(shellQuote).join(" ")} ${ownerFlag}`;
}

export function hookConfigPath(options: HarnessScope): string {
  const base = options.scope === "global" ? options.home : resolveProjectPath(options.projectPath);
  return path.join(base, HOST_SPECS[options.harness].memory.config[options.scope]);
}

/** The host's skill files for `skill`, rendered from system_prompts/<skill>/<host>/. */
export function skillFiles(harness: RecallHarness, base: string, skill: string, render: (template: string) => string) {
  const { skills, skillFiles: names } = HOST_SPECS[harness].memory;
  return names.map((name) => ({
    file: path.join(base, skills, skill, name),
    render: () => render(readPrompt(skill, harness, name)),
  }));
}

/** One prompt hook and the skill the user types to trigger it. */
interface PromptHookSpec {
  skill: HookSkill;
  owner: string;
  ownerFlag: string;
  /** Names the install in errors, e.g. "Recall hook". */
  label: string;
  /** The hook's CLI words after the entry file. */
  args: readonly string[];
}

const recallSpec = (options: RecallInstallOptions): PromptHookSpec => ({
  skill: "recall", owner: RECALL_OWNER, ownerFlag: RECALL_OWNER_FLAG, label: "Recall hook",
  args: [
    "hook", "--harness", options.harness, "--mode", options.mode,
    ...(options.scope === "project" ? ["--project", resolveProjectPath(options.projectPath)] : []),
    ...(options.local ? ["--local"] : []),
  ],
});

// The prompt-enhance hook reads only the prompt, so both scopes run the same command, with no --project.
const promptReframeSpec = (harness: RecallHarness): PromptHookSpec => ({
  skill: "prompt-reframe", owner: PROMPT_REFRAME_OWNER, ownerFlag: PROMPT_ENHANCE_OWNER_FLAG, label: "Prompt-enhance hook",
  args: ["prompt-enhance", "--harness", harness],
});

export function recallHookCommand(options: RecallInstallOptions): string {
  const spec = recallSpec(options);
  return hookCommand(options.runtime ?? currentHookRuntime(), spec.args, spec.ownerFlag);
}

export function installRecallHooks(options: RecallInstallOptions): string[] {
  return installPromptHook({ ...options, enabled: options.mode !== "off" }, recallSpec(options));
}

/** The prompt-reframe skill plus its manual prompt-enhance hook (src/hosts/prompt-enhance.ts). */
export function installPromptReframe(options: PromptHookInstallOptions): string[] {
  return installPromptHook(options, promptReframeSpec(options.harness));
}

/** Installs (or with enabled false, removes) a skill and its one owned UserPromptSubmit handler; other handlers stay. */
function installPromptHook(options: PromptHookInstallOptions, spec: PromptHookSpec): string[] {
  const base = scopeBase(options, spec.skill);
  const config = hookConfigPath(options);
  const existing = readOptional(config);
  // Built before any write: building the command validates the runtime.
  const command = options.enabled ? hookCommand(options.runtime ?? currentHookRuntime(), spec.args, spec.ownerFlag) : undefined;
  // Disabling never creates or reformats a config that holds no handler of ours.
  const next = options.enabled || hasCommandHook(existing, "UserPromptSubmit", spec.ownerFlag)
    ? mergeCommandHookConfig(existing, command, "UserPromptSubmit", spec.ownerFlag)
    : undefined;
  if (options.enabled) refuseDuplicateHook(options, config, spec);
  return installOwnedFiles({
    enabled: options.enabled, owner: spec.owner, what: `${spec.skill} skill`, label: spec.label,
    files: skillFiles(options.harness, base, spec.skill, (template) => template),
    config: next !== undefined && next !== existing ? { file: config, content: next } : undefined,
  }, options.fileOps);
}

/** One spelling per file (symlinks resolved), so a project that is the home folder is not its own duplicate. */
const canonical = (file: string) => path.join(resolveProjectPath(path.dirname(file)), path.basename(file));

/** Two copies of one hook would run twice per prompt, so the other scope (and any file the host also loads) must be free. */
function refuseDuplicateHook(options: HarnessScope, config: string, spec: PromptHookSpec): void {
  const project = resolveProjectPath(options.projectPath);
  const others = [
    hookConfigPath({ ...options, scope: options.scope === "global" ? "project" : "global" }),
    ...HOST_SPECS[options.harness].memory.alsoLoaded.map((file) => path.join(project, file)),
  ];
  const self = canonical(config);
  const duplicate = others.find((file) => canonical(file) !== self && hasCommandHook(readOptional(file), "UserPromptSubmit", spec.ownerFlag));
  if (duplicate) throw new Error(`${spec.label} is already installed in ${duplicate}. Disable that scope first so it does not run twice per prompt.`);
}
