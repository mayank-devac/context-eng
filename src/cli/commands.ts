import { parseArgs } from "node:util";
import { MAX_HITS } from "../constants/limits.js";
import type { RecallMode } from "../hosts/recall-hook.js";
import {
  HOST_SPECS,
  RECALL_HARNESSES,
  SETUP_HOSTS,
  type HostId,
  type InstallScope,
  type RecallHarness,
  type SetupHost,
} from "../hosts/specs.js";
import { SCOPE_CHOICES, type ScopeChoice } from "../memory/categories.js";

export const USAGE = `Usage:
  context-eng mcp [--project <path>]
  context-eng doctor [--project <path>]
  context-eng recall --query <text> [--project <path>] [--scope global|project|both] [--limit <1-50>] [--local]
  context-eng init [--project <path>] [--yes]
  context-eng init --recall manual|automatic|off [--harness claude|codex|opencode] [--scope global|project] [--project <path>] [--local] [--yes]
  context-eng init --postsession manual|off [--harness claude|codex|opencode] [--scope global|project] [--project <path>] [--yes]
  context-eng init --prompt-reframe manual|off [--harness claude|codex|opencode] [--scope global|project] [--project <path>] [--yes]
  context-eng init --codex-only
  context-eng init --opencode-only
  context-eng init --cursor-only [--scope global|project|both] [--project <path>]
  context-eng init --claude-only [--scope global|project|both] [--project <path>]
  context-eng hook --harness claude|codex --mode manual|automatic [--project <path>] [--local]
  context-eng prompt-enhance --harness claude|codex
`;

/** Every flag of every command. Which command accepts which is in ACCEPTS. */
const FLAGS = {
  project: { type: "string" },
  scope: { type: "string" },
  query: { type: "string" },
  limit: { type: "string" },
  local: { type: "boolean" },
  recall: { type: "string" },
  postsession: { type: "string" },
  "prompt-reframe": { type: "string" },
  harness: { type: "string" },
  mode: { type: "string" },
  yes: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  "context-eng-recall": { type: "boolean" },
  "context-eng-postsession": { type: "boolean" },
  "context-eng-prompt-enhance": { type: "boolean" },
  "claude-only": { type: "boolean" },
  "codex-only": { type: "boolean" },
  "cursor-only": { type: "boolean" },
  "opencode-only": { type: "boolean" },
} as const;
type Flag = Exclude<keyof typeof FLAGS, "help">;
type Values = ReturnType<typeof parseArgs<{ options: typeof FLAGS; allowPositionals: true }>>["values"];

/** `init` has five forms, picked by --recall, --postsession, --prompt-reframe, or a --<host>-only flag. */
type Form =
  | "mcp" | "doctor" | "recall" | "hook" | "postsession" | "prompt-enhance"
  | "init" | "init --recall" | "init --postsession" | "init --prompt-reframe" | "init --<host>-only";

const HOOK_HOST_FLAGS = ["claude-only", "codex-only", "opencode-only"] as const satisfies readonly Flag[];
const POINTER_HOST_FLAGS = ["codex-only", "opencode-only", "cursor-only", "claude-only"] as const satisfies readonly Flag[];

/** Each form names the flags it accepts; anything else is refused before any work starts. */
const ACCEPTS: Record<Form, readonly Flag[]> = {
  mcp: ["project"],
  doctor: ["project"],
  recall: ["query", "project", "scope", "limit", "local"],
  hook: ["harness", "mode", "project", "local", "context-eng-recall"],
  postsession: ["harness", "project", "context-eng-postsession"],
  "prompt-enhance": ["harness", "context-eng-prompt-enhance"],
  init: ["project", "yes"],
  "init --recall": ["recall", "harness", "scope", "project", "local", "yes", ...HOOK_HOST_FLAGS],
  "init --postsession": ["postsession", "harness", "scope", "project", "yes", ...HOOK_HOST_FLAGS],
  "init --prompt-reframe": ["prompt-reframe", "harness", "scope", "project", "yes", ...HOOK_HOST_FLAGS],
  "init --<host>-only": ["scope", "project", ...POINTER_HOST_FLAGS],
};

const HOOK_HOSTS_ONLY = "This integration supports Claude Code, Codex, and OpenCode; select one with --harness";

/** Refusals that need more than "does not accept": what to do instead. */
const HOOK_FLAGS_NEED_HOOK_SETUP = "Hook configuration flags require init --recall, --postsession, or --prompt-reframe";
const ONE_SETUP_AT_A_TIME = "Configure recall, postsession, and prompt-reframe separately";
const REFUSAL_HINTS: Partial<Record<Form, Partial<Record<Flag, string>>>> = {
  init: { harness: HOOK_FLAGS_NEED_HOOK_SETUP },
  "init --<host>-only": { harness: HOOK_FLAGS_NEED_HOOK_SETUP },
  "init --recall": { postsession: ONE_SETUP_AT_A_TIME, "prompt-reframe": ONE_SETUP_AT_A_TIME, "cursor-only": HOOK_HOSTS_ONLY },
  "init --postsession": {
    "prompt-reframe": ONE_SETUP_AT_A_TIME,
    local: "postsession uses the harness model; --local only applies to recall",
    "cursor-only": HOOK_HOSTS_ONLY,
  },
  "init --prompt-reframe": {
    local: "prompt-reframe uses the harness model; --local only applies to recall",
    "cursor-only": HOOK_HOSTS_ONLY,
  },
};

export type PointerHost = HostId;
const RECALL_MODES = ["manual", "automatic", "off"] as const satisfies readonly RecallMode[];
export type HookSetup =
  | { kind: "recall"; mode: RecallMode }
  | { kind: "postsession"; enabled: boolean }
  | { kind: "prompt-reframe"; enabled: boolean };

/** One parsed command line. Every field is validated; handlers never see raw flags. */
export type Command =
  | { name: "help" }
  | { name: "mcp"; project: string | undefined }
  | { name: "doctor"; project: string | undefined }
  | { name: "recall"; query: string; project: string | undefined; scope: ScopeChoice; limit: number; local: boolean }
  | { name: "hook"; harness: RecallHarness; mode: RecallMode; project: string | undefined; local: boolean }
  | { name: "postsession" }
  | { name: "prompt-enhance"; harness: RecallHarness }
  | { name: "init"; project: string | undefined; yes: boolean }
  | {
    name: "init-hooks";
    setup: HookSetup;
    /** undefined: choose at run time (every host when disabling, else the installed ones). */
    hosts: readonly SetupHost[] | undefined;
    scope: InstallScope;
    project: string | undefined;
    local: boolean;
    yes: boolean;
    notices: readonly string[];
  }
  | { name: "init-pointers"; hosts: readonly PointerHost[]; scope: ScopeChoice; project: string | undefined };

/** The command line was not understood at all: print USAGE and exit 1. */
export class UsageError extends Error {
  override name = "UsageError";
}

export function parseCommand(argv: readonly string[]): Command {
  let values: Values;
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({ args: [...argv], options: FLAGS, allowPositionals: true, strict: true }));
  } catch (error) {
    throw new UsageError("unknown flag or missing flag value", { cause: error });
  }
  if (values.help) return { name: "help" };
  if (positionals.length !== 1) throw new UsageError("expected exactly one command");
  const form = formOf(positionals[0]!, values);
  refuseForeignFlags(form, values);
  return build(form, values);
}

function formOf(command: string, values: Values): Form {
  switch (command) {
    case "mcp":
    case "doctor":
    case "recall":
    case "hook":
    case "postsession":
    case "prompt-enhance":
      return command;
    case "init":
      if (values.recall !== undefined) return "init --recall";
      if (values.postsession !== undefined) return "init --postsession";
      if (values["prompt-reframe"] !== undefined) return "init --prompt-reframe";
      if (POINTER_HOST_FLAGS.some((flag) => values[flag])) return "init --<host>-only";
      return "init";
    default:
      throw new UsageError(`unknown command: ${command}`);
  }
}

function refuseForeignFlags(form: Form, values: Values): void {
  const accepted = ACCEPTS[form];
  for (const flag of Object.keys(values) as Array<keyof Values>) {
    if (flag === "help" || accepted.includes(flag)) continue;
    const hint = REFUSAL_HINTS[form]?.[flag];
    throw new Error(hint ?? `${form} does not accept --${flag}. It accepts: ${accepted.map((name) => `--${name}`).join(", ")}`);
  }
}

function build(form: Form, values: Values): Command {
  switch (form) {
    case "mcp":
    case "doctor":
      return { name: form, project: values.project };
    case "recall":
      return {
        name: "recall",
        query: required(values.query?.trim() || undefined, "recall requires --query <text>"),
        project: values.project,
        scope: oneOf(values.scope ?? "both", SCOPE_CHOICES, "--scope must be global, project, or both"),
        limit: hitLimit(values.limit),
        local: values.local === true,
      };
    case "hook":
      return {
        name: "hook",
        harness: recallHarness(required(values.harness, "hook requires --harness claude or codex")),
        mode: recallMode(values.mode ?? "manual"),
        project: values.project,
        local: values.local === true,
      };
    case "postsession":
      recallHarness(required(values.harness, "postsession requires --harness claude or codex"));
      return { name: "postsession" };
    case "prompt-enhance":
      return {
        name: "prompt-enhance",
        harness: recallHarness(required(values.harness, "prompt-enhance requires --harness claude or codex")),
      };
    case "init":
      return { name: "init", project: values.project, yes: values.yes === true };
    case "init --recall":
    case "init --postsession":
    case "init --prompt-reframe":
      return initHooks(values);
    case "init --<host>-only":
      return initPointers(values);
  }
}

function initPointers(values: Values): Command {
  const hosts = POINTER_HOST_FLAGS.filter((flag) => values[flag]).map((flag) => hostOfFlag(flag));
  const scope = oneOf(values.scope ?? (values.project === undefined ? "global" : "project"), SCOPE_CHOICES,
    "scope must be one of: global, project, both");
  // Refuse before any write: otherwise the global file is written and then the project one fails.
  const wantsProjectFile = scope !== "global" && hosts.some((host) => "project" in HOST_SPECS[host].rules);
  if (wantsProjectFile && values.project === undefined) throw new Error("scope project or both requires --project <path>");
  return { name: "init-pointers", hosts, scope, project: values.project };
}

function initHooks(values: Values): Command {
  const setup = hookSetup(values);
  const notices = values.postsession === "on"
    ? ["--postsession on is deprecated; installing manual postsession. Use --postsession manual."]
    : [];
  const scope = oneOf(values.scope ?? "global", ["global", "project"], "hook setup scope must be global or project");
  if (scope === "project" && values.project === undefined) throw new Error("project hook setup requires --project <path>");
  const hosts = hookHosts(values);
  if (setup.kind === "recall" && setup.mode === "automatic" && hosts?.some((id) => HOST_SPECS[id].memory.kind !== "hooks")) {
    throw new Error("OpenCode has no prompt hook, so its recall is manual only. Use --recall manual for --harness opencode.");
  }
  return { name: "init-hooks", setup, hosts, scope, project: values.project, local: values.local === true, yes: values.yes === true, notices };
}

function hookSetup(values: Values): HookSetup {
  if (values.recall !== undefined) return { kind: "recall", mode: recallMode(values.recall) };
  if (values["prompt-reframe"] !== undefined) {
    const mode = oneOf(values["prompt-reframe"], ["manual", "off"], "prompt-reframe must be manual or off");
    return { kind: "prompt-reframe", enabled: mode === "manual" };
  }
  return { kind: "postsession", enabled: postsessionEnabled(values.postsession ?? "") };
}

function hookHosts(values: Values): SetupHost[] | undefined {
  const fromFlags = HOOK_HOST_FLAGS.filter((flag) => values[flag]).map((flag) => hostOfFlag(flag) as SetupHost);
  if (values.harness !== undefined && fromFlags.length > 0) throw new Error("use --harness or the --*-only flags, not both");
  if (values.harness !== undefined) {
    return [oneOf(values.harness, SETUP_HOSTS, "hook setup supports --harness claude, codex, or opencode")];
  }
  return fromFlags.length > 0 ? fromFlags : undefined;
}

function hostOfFlag(flag: (typeof POINTER_HOST_FLAGS)[number]): PointerHost {
  return flag.slice(0, -"-only".length) as PointerHost;
}

const recallHarness = (value: string) => oneOf(value, RECALL_HARNESSES, "recall hooks support --harness claude or codex");
const recallMode = (value: string) => oneOf(value, RECALL_MODES, "recall mode must be manual, automatic, or off");

/** `on` is a deprecated alias for `manual`. */
function postsessionEnabled(value: string): boolean {
  return oneOf(value, ["manual", "on", "off"], "postsession must be manual or off (on is a deprecated alias for manual)") !== "off";
}

function hitLimit(raw: string | undefined): number {
  const limit = raw === undefined ? MAX_HITS : Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_HITS) throw new Error(`--limit must be an integer from 1 to ${MAX_HITS}`);
  return limit;
}

function required<T>(value: T | undefined, message: string): T {
  if (value === undefined) throw new Error(message);
  return value;
}

function oneOf<const T extends string>(value: string, allowed: readonly T[], message: string): T {
  if (!(allowed as readonly string[]).includes(value)) throw new Error(message);
  return value as T;
}
