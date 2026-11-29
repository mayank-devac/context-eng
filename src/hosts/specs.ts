import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

// Every per-host fact lives in HOST_SPECS. Other code reads a spec field (or
// switches on a format / kind) instead of checking a host's name, so a new
// host is one record here plus, at most, a writer for a new config format.

/** Report, menu and detection order. */
export const HOST_IDS = ["cursor", "claude", "codex", "opencode"] as const;
export type HostId = (typeof HOST_IDS)[number];
export type { Scope as InstallScope } from "../memory/categories.js";
import type { Scope as InstallScope } from "../memory/categories.js";
export interface McpLaunch { command: string; args: string[] }
type HomeFile = (home: string, env: NodeJS.ProcessEnv) => string;
type HomeNote = (home: string, env: NodeJS.ProcessEnv) => string | undefined;

interface HostSpec {
  detect: { command: string; paths: (home: string, env: NodeJS.ProcessEnv) => string[] };
  /** The MCP config file (relative to home); harness.ts has one reader and writer per format. */
  mcp:
    | { format: "json"; file: string; alsoInProject: boolean; server: (launch: McpLaunch) => Record<string, unknown> }
    | { format: "toml"; file: string }
    | { format: "opencode" };
  /** The instructions pointer; `project` is relative to the project root. Cursor's .mdc rules need frontmatter. */
  /** `globalNote`: what init adds after the global file's path, when the host may not load that file later. */
  rules: { global: HomeFile; project?: string; frontmatter?: boolean; globalNote?: HomeNote };
  /**
   * Where `init --recall` / `--postsession` install, relative to home or the project root.
   * `alsoLoaded`: project hook files the host also reads, which init never writes but must not duplicate.
   */
  memory:
    | { kind: "none" }
    | { kind: "hooks"; config: Record<InstallScope, string>; alsoLoaded: readonly string[]; skills: string; skillFiles: readonly string[] }
    | { kind: "commands"; global: HomeFile; project: string };
}

const RULE_FILE = "context-eng-memory";

export const HOST_SPECS = {
  cursor: {
    detect: { command: "cursor", paths: (home) => [path.join(home, ".cursor")] },
    mcp: { format: "json", file: ".cursor/mcp.json", alsoInProject: true, server: ({ command, args }) => ({ command, args }) },
    rules: { global: (home) => path.join(home, ".cursor", "rules", `${RULE_FILE}.mdc`), project: `.cursor/rules/${RULE_FILE}.mdc`, frontmatter: true },
    memory: { kind: "none" },
  },
  claude: {
    detect: { command: "claude", paths: (home) => [path.join(home, ".claude"), path.join(home, ".claude.json")] },
    mcp: { format: "json", file: ".claude.json", alsoInProject: false, server: ({ command, args }) => ({ type: "stdio", command, args }) },
    rules: { global: (home) => path.join(home, ".claude", "CLAUDE.md"), project: `.claude/rules/${RULE_FILE}.md` },
    memory: {
      kind: "hooks", config: { global: ".claude/settings.json", project: ".claude/settings.local.json" },
      alsoLoaded: [".claude/settings.json"], skills: ".claude/skills", skillFiles: ["SKILL.md"],
    },
  },
  codex: {
    detect: { command: "codex", paths: (home) => [path.join(home, ".codex")] },
    mcp: { format: "toml", file: ".codex/config.toml" },
    rules: { global: (home) => path.join(home, ".codex", "AGENTS.md") },
    memory: {
      kind: "hooks", config: { global: ".codex/hooks.json", project: ".codex/hooks.json" },
      alsoLoaded: [], skills: ".agents/skills", skillFiles: ["SKILL.md", "agents/openai.yaml"],
    },
  },
  opencode: {
    detect: { command: "opencode", paths: (home, env) => [opencodeConfigDir(home, env), path.join(home, ".opencode")] },
    mcp: { format: "opencode" },
    rules: {
      global: (home, env) => opencodeRulesFile(home, env).file,
      globalNote: (home, env) => {
        const { agentsFile, claudeFallback } = opencodeRulesFile(home, env);
        return claudeFallback
          ? `(OpenCode reads it while ${agentsFile} is absent; Claude Code reads it too. ` +
            "If you create that AGENTS.md later, rerun context-eng init --opencode-only)"
          : undefined;
      },
    },
    // OpenCode has no shell prompt hook, so recall and postsession are custom commands instead.
    memory: { kind: "commands", global: (home, env) => path.join(opencodeConfigDir(home, env), "commands"), project: ".opencode/commands" },
  },
} as const satisfies Record<HostId, HostSpec>;

type MemoryKind<Id extends HostId> = (typeof HOST_SPECS)[Id]["memory"]["kind"];
/** Hosts with shell prompt hooks, which take recall hooks and postsession skills (Claude Code, Codex). */
export type RecallHarness = { [Id in HostId]: MemoryKind<Id> extends "hooks" ? Id : never }[HostId];
/** Hosts `init --recall` / `--postsession` can set up: the prompt-hook hosts plus OpenCode's commands. */
export type SetupHost = { [Id in HostId]: MemoryKind<Id> extends "none" ? never : Id }[HostId];
export const RECALL_HARNESSES = HOST_IDS.filter((id): id is RecallHarness => HOST_SPECS[id].memory.kind === "hooks");
export const SETUP_HOSTS = HOST_IDS.filter((id): id is SetupHost => HOST_SPECS[id].memory.kind !== "none");

export type HostHit = { id: HostId; installed: true; via: string } | { id: HostId; installed: false };

export function pathHasCommand(name: string): boolean {
  try {
    execFileSync(process.platform === "win32" ? "where" : "which", [name], { stdio: "ignore" });
    return true;
  } catch {
    return false; // `which` exits non-zero when the command is absent; that is the answer, not a failure.
  }
}

/** Finds each host once: its command on PATH first, then its config folders. */
export function detectHosts(input: { home: string; hasCommand: (name: string) => boolean; env?: NodeJS.ProcessEnv }): HostHit[] {
  return HOST_IDS.map((id): HostHit => {
    const { command, paths } = HOST_SPECS[id].detect;
    if (input.hasCommand(command)) return { id, installed: true, via: `${command} on PATH` };
    const found = paths(input.home, input.env ?? process.env).find((file) => existsSync(file));
    return found === undefined ? { id, installed: false } : { id, installed: true, via: displayHomePath(input.home, found) };
  });
}

function displayHomePath(home: string, file: string): string {
  const rel = path.relative(home, file);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel) ? `~/${rel.split(path.sep).join("/")}` : file;
}

/** OpenCode keeps its global config, rules and commands in $XDG_CONFIG_HOME/opencode, by default ~/.config/opencode. */
export function opencodeConfigDir(home: string, env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env.XDG_CONFIG_HOME;
  return path.join(xdg !== undefined && xdg !== "" && path.isAbsolute(xdg) ? xdg : path.join(home, ".config"), "opencode");
}

/** The config files OpenCode reads in one directory, in the order init prefers them. */
export function opencodeConfigFiles(dir: string): [json: string, jsonc: string] {
  return [path.join(dir, "opencode.json"), path.join(dir, "opencode.jsonc")];
}

/** The global config init edits: opencode.json, else an existing opencode.jsonc. */
export function opencodeConfigFile(home: string, env?: NodeJS.ProcessEnv): string {
  const [json, jsonc] = opencodeConfigFiles(opencodeConfigDir(home, env));
  return !existsSync(json) && existsSync(jsonc) ? jsonc : json;
}

/** `file` is what OpenCode loads; `claudeFallback` says it is ~/.claude/CLAUDE.md because `agentsFile` is absent. */
export interface OpencodeRulesFile { file: string; agentsFile: string; claudeFallback: boolean }

const envFlagSet = (value: string | undefined) => value !== undefined && value !== "" && value !== "0" && value.toLowerCase() !== "false";

/** OpenCode reads its own AGENTS.md, or ~/.claude/CLAUDE.md while that is absent and the Claude Code fallback is on. */
export function opencodeRulesFile(home: string, env: NodeJS.ProcessEnv = process.env): OpencodeRulesFile {
  const agentsFile = path.join(opencodeConfigDir(home, env), "AGENTS.md");
  const claude = path.join(home, ".claude", "CLAUDE.md");
  const fallbackOff = envFlagSet(env.OPENCODE_DISABLE_CLAUDE_CODE) || envFlagSet(env.OPENCODE_DISABLE_CLAUDE_CODE_PROMPT);
  const claudeFallback = !existsSync(agentsFile) && existsSync(claude) && !fallbackOff;
  return { file: claudeFallback ? claude : agentsFile, agentsFile, claudeFallback };
}
