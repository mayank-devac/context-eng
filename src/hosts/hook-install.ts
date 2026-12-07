import path from "node:path";
import { RECALL_OWNER, RECALL_OWNER_FLAG } from "../constants/strings.js";
import { errorMessage } from "../lib/errors.js";
import { isFile, readOptional } from "../lib/fs.js";
import { type JsonObject, parseJsonObject, plainObject, toJson } from "../lib/json-config.js";
import { packageRoot, readPrompt } from "../lib/package-root.js";
import { resolveProjectPath } from "../memory/paths.js";
import { installOwnedFiles, type ScopeOptions, scopeBase } from "./owned-files.js";
import { HOOK_TIMEOUT_SECONDS, type RecallMode } from "./recall-hook.js";
import { HOST_SPECS, type RecallHarness } from "./specs.js";

// Recall and prompt-enhance are each a prompt hook plus a skill in Claude Code and Codex.
// The hook-config helpers are shared with postsession, which only removes a legacy Stop hook.

export interface HookRuntime { nodePath: string; entryPath: string; loader?: string }
export type HarnessScope = ScopeOptions & { harness: RecallHarness };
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
export function hookCommand(runtime: HookRuntime | undefined, args: readonly string[], ownerFlag: string): string {
  const resolved = runtime ?? currentHookRuntime();
  validateHookRuntime(resolved);
  const words = [resolved.nodePath, ...(resolved.loader ? ["--import", resolved.loader] : []), resolved.entryPath, ...args];
  return `${words.map(shellQuote).join(" ")} ${ownerFlag}`;
}

export function recallHookCommand(options: RecallInstallOptions): string {
  return hookCommand(options.runtime, [
    "hook", "--harness", options.harness, "--mode", options.mode,
    ...(options.scope === "project" ? ["--project", resolveProjectPath(options.projectPath)] : []),
    ...(options.local ? ["--local"] : []),
  ], RECALL_OWNER_FLAG);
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

export function installRecallHooks(options: RecallInstallOptions): string[] {
  const base = scopeBase(options, "recall");
  const config = hookConfigPath(options);
  const existing = readOptional(config);
  const active = options.mode !== "off";
  const command = active ? recallHookCommand(options) : undefined;
  // Turning recall off never creates or reformats a config that has no recall hook.
  const next = active || hasCommandHook(existing, "UserPromptSubmit", RECALL_OWNER_FLAG)
    ? mergeCommandHookConfig(existing, command, "UserPromptSubmit", RECALL_OWNER_FLAG)
    : undefined;
  if (active) refuseDuplicateHook(options, config, RECALL_OWNER_FLAG, "Recall", "duplicate retrieval");
  return installOwnedFiles({
    enabled: active, owner: RECALL_OWNER, what: "recall skill", label: "Recall hook",
    files: skillFiles(options.harness, base, "recall", (template) => template),
    config: next !== undefined && next !== existing ? { file: config, content: next } : undefined,
  }, options.fileOps);
}

/** One spelling per file (symlinks resolved), so a project that is the home folder is not its own duplicate. */
const canonical = (file: string) => path.join(resolveProjectPath(path.dirname(file)), path.basename(file));

/** Two installed copies of one hook would run twice per prompt, so the other scope (and any file the host also loads) must be free. */
export function refuseDuplicateHook(options: HarnessScope, config: string, ownerFlag: string, label: string, effect: string): void {
  const project = resolveProjectPath(options.projectPath);
  const others = [
    hookConfigPath({ ...options, scope: options.scope === "global" ? "project" : "global" }),
    ...HOST_SPECS[options.harness].memory.alsoLoaded.map((file) => path.join(project, file)),
  ];
  const self = canonical(config);
  const duplicate = others.find((file) => canonical(file) !== self && hasCommandHook(readOptional(file), "UserPromptSubmit", ownerFlag));
  if (duplicate) throw new Error(`${label} is already installed in ${duplicate}. Disable that scope first to avoid ${effect}.`);
}
