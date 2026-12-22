import { existsSync } from "node:fs";
import path from "node:path";
import { MARKER_START, PACKAGE_NAME } from "../constants/strings.js";
import { assertNever, errorMessage } from "../lib/errors.js";
import { readOptional } from "../lib/fs.js";
import { plainObject } from "../lib/json-config.js";
import { packageVersion } from "../lib/package-root.js";
import { mcpServerEntry, opencodeServerEntry, readCodexServer, unwrapCmd, usesPackageRunner } from "./harness.js";
import { HOST_IDS, HOST_SPECS, type HostId, opencodeConfigDir, opencodeConfigFiles } from "./specs.js";

// `context-eng doctor`: a read-only check of every place that launches context-eng
// (MCP servers and prompt hooks), read with init's own parsers. It reports
//   - a launch through npx / pnpm dlx, which can run the wrong code
//   - an absolute path that no longer exists (for example after a Node upgrade)
//   - an older context-eng than the one running doctor (an update under a new Node leaves the old copy behind)
//   - a source folder, which npm updates never reach

type DoctorLevel = "ok" | "warn" | "error";
interface DoctorFinding { level: DoctorLevel; file: string; what: string; message: string }
type Exists = (file: string) => boolean;
/** The path functions doctor needs; tests pass path.win32 to check Windows rules on any OS. */
type PathApi = Pick<typeof path, "isAbsolute" | "dirname" | "join">;

const NPX_HINT = "uses npx/pnpm dlx; inside a folder whose package.json is named context-eng that runs the folder's code. " +
  "Install globally (npm i -g context-eng) and rerun context-eng init.";
const MISSING_HINT = "rerun context-eng init (and context-eng init --recall ...) from your current install.";
const REPLACE_HINT = "Rerun context-eng init and say yes to replacing the entry (for a hook: context-eng init --recall ... or --prompt-reframe ...).";
const SERVER = "MCP server";
/** The order doctor has always printed servers in. */
const SERVER_ORDER: readonly HostId[] = ["claude", "cursor", "codex", "opencode"];

/** Compares the major.minor.patch numbers. */
export function isOlderVersion(version: string, than: string): boolean {
  return version.localeCompare(than, "en", { numeric: true }) < 0;
}

/** Why the context-eng copy a launch starts is not the release the user expects, or undefined when it is fine. */
function outdatedCopy(launch: readonly string[], paths: PathApi): string | undefined {
  const entry = launch.find((word) => paths.isAbsolute(word) && /[/\\]cli-entry\.[jt]s$/.test(word));
  if (entry === undefined) return undefined;
  const root = paths.dirname(paths.dirname(entry));
  if (entry.endsWith(".ts")) return `runs the source folder ${root}, which npm updates never reach. ${REPLACE_HINT}`;
  if (readOptional(paths.join(root, "package.json")) === null) return undefined;
  try {
    const version = packageVersion(root);
    const running = packageVersion();
    return isOlderVersion(version, running) ? `starts ${version}, but you are running ${running}. ${REPLACE_HINT}` : undefined;
  } catch (error) {
    return `cannot tell which version ${root} is (${errorMessage(error)}); reinstall context-eng`;
  }
}

/** Checks one launch, given as its separate words (command first). */
export function checkLaunch(file: string, what: string, launch: readonly string[], exists: Exists, paths: PathApi = path): DoctorFinding {
  if (usesPackageRunner(launch)) return { level: "warn", file, what, message: NPX_HINT };
  const missing = unwrapCmd(launch).filter((word) => paths.isAbsolute(word) && !exists(word));
  if (missing.length > 0) return { level: "error", file, what, message: `missing ${missing.join(", ")}; ${MISSING_HINT}` };
  const outdated = outdatedCopy(launch, paths);
  if (outdated !== undefined) return { level: "warn", file, what, message: outdated };
  return { level: "ok", file, what, message: launch.join(" ") };
}

/** Splits a hook command written by recallHookCommand: 'quoted' words or bare words. */
export function shellWords(command: string): string[] {
  return [...command.matchAll(/'((?:[^']|'"'"')*)'|(\S+)/g)]
    .map((match) => (match[1] !== undefined ? match[1].replaceAll(`'"'"'`, "'") : match[2] ?? ""));
}

const serverFinding = (file: string, level: DoctorLevel, message: string): DoctorFinding => ({ level, file, what: SERVER, message });
/** A server entry init would see but the host could not start. */
const notAnObject = (file: string) => serverFinding(file, "error", `the ${PACKAGE_NAME} entry must be a JSON object`);

/** Reads one config: a missing file has nothing to check; any other read or parse failure is a finding. */
function inspect(file: string, what: string, check: (text: string) => DoctorFinding[]): DoctorFinding[] {
  try {
    const text = readOptional(file);
    return text === null ? [] : check(text);
  } catch (error) {
    // A JSON syntax error keeps doctor's short wording; anything else (EACCES, a wrong shape) says what failed.
    const syntax = error instanceof SyntaxError || (error instanceof Error && error.cause instanceof SyntaxError);
    return [{ level: "error", file, what, message: syntax ? "config is not valid JSON" : errorMessage(error) }];
  }
}

function jsonServer(file: string, text: string, exists: Exists): DoctorFinding[] {
  const entry = mcpServerEntry(text);
  if (entry === undefined) return [];
  if (!plainObject(entry)) return [notAnObject(file)];
  const { command, args } = entry;
  return [checkLaunch(file, SERVER, [String(command ?? ""), ...(Array.isArray(args) ? args.map(String) : [])], exists)];
}

function codexServer(file: string, text: string, exists: Exists): DoctorFinding[] {
  const server = readCodexServer(text);
  switch (server.kind) {
    case "absent": return [];
    case "unreadable": return [serverFinding(file, "warn", `could not read it (${server.reason}); check it by hand`)];
    case "found": return [checkLaunch(file, SERVER, [server.command, ...server.args], exists)];
    default: return assertNever(server);
  }
}

/** One OpenCode config file, read once for both the server check and the instructions check. */
type OpencodeConfig = { file: string } & ({ state: "absent" } | { state: "broken"; error: string } | { state: "found"; entry: unknown });

function readOpencodeConfig(file: string): OpencodeConfig {
  let text: string | null = null;
  try {
    text = readOptional(file);
    const entry = opencodeServerEntry(text);
    return entry === undefined ? { file, state: "absent" } : { file, state: "found", entry };
  } catch (error) {
    // A broken config that never mentions context-eng is OpenCode's problem, not a context-eng launch.
    return text !== null && !text.includes(PACKAGE_NAME) ? { file, state: "absent" } : { file, state: "broken", error: errorMessage(error) };
  }
}

function opencodeServer(config: OpencodeConfig, exists: Exists): DoctorFinding[] {
  const { file } = config;
  if (config.state === "absent") return [];
  if (config.state === "broken") return [serverFinding(file, "error", config.error)];
  const { entry } = config;
  if (!plainObject(entry)) return [notAnObject(file)];
  // A remote server is reached over its URL; there is no local command to check.
  if (entry.type === "remote") return [serverFinding(file, "ok", "remote server; no local launch to check")];
  const { command } = entry;
  if (!Array.isArray(command) || command.length === 0) return [serverFinding(file, "error", "command must be a non-empty array")];
  return [checkLaunch(file, SERVER, command.map(String), exists)];
}

/**
 * OpenCode loads one global rules file: its AGENTS.md, or ~/.claude/CLAUDE.md
 * while AGENTS.md is absent. init writes the instructions into whichever it
 * loads then, so creating AGENTS.md later silently drops them. Warn about that.
 */
function opencodeInstructions(home: string, env: NodeJS.ProcessEnv): DoctorFinding[] {
  const file = HOST_SPECS.opencode.rules.global(home, env);
  const finding = (level: DoctorLevel, message: string): DoctorFinding[] => [{ level, file, what: "OpenCode instructions", message }];
  try {
    if (readOptional(file)?.includes(MARKER_START) === true) return [];
  } catch (error) {
    return finding("error", errorMessage(error));
  }
  return finding("warn", "OpenCode loads this file but it has no context-eng instructions; rerun context-eng init --opencode-only");
}

function opencodeServers(home: string, projectPath: string, env: NodeJS.ProcessEnv, exists: Exists): DoctorFinding[] {
  const dir = opencodeConfigDir(home, env);
  const globalFiles: readonly string[] = opencodeConfigFiles(dir);
  const configs = [...new Set([dir, projectPath, path.join(projectPath, ".opencode")].flatMap(opencodeConfigFiles))].map(readOpencodeConfig);
  const configured = configs.some((config) => config.state === "found" && globalFiles.includes(config.file));
  return [...configs.flatMap((config) => opencodeServer(config, exists)), ...(configured ? opencodeInstructions(home, env) : [])];
}

function servers(id: HostId, home: string, projectPath: string, env: NodeJS.ProcessEnv, exists: Exists): DoctorFinding[] {
  const mcp = HOST_SPECS[id].mcp;
  switch (mcp.format) {
    case "json": return [home, ...(mcp.alsoInProject ? [projectPath] : [])].map((base) => path.join(base, mcp.file))
      .flatMap((file) => inspect(file, SERVER, (text) => jsonServer(file, text, exists)));
    case "toml": {
      const file = path.join(home, mcp.file);
      return inspect(file, SERVER, (text) => codexServer(file, text, exists));
    }
    case "opencode": return opencodeServers(home, projectPath, env, exists);
    default: return assertNever(mcp);
  }
}

/** Every context-eng `command` string anywhere in a hook config. */
function hookCommands(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(hookCommands);
  if (!plainObject(value)) return [];
  return Object.entries(value).flatMap(([key, item]) =>
    (key === "command" && typeof item === "string" && item.includes(PACKAGE_NAME) ? [item] : hookCommands(item)));
}

/** Every hook config a host loads: the global one, then the project's (shared files first). */
function hookFiles(id: HostId, home: string, projectPath: string): string[] {
  const memory = HOST_SPECS[id].memory;
  if (memory.kind !== "hooks") return [];
  return [path.join(home, memory.config.global), ...[...memory.alsoLoaded, memory.config.project].map((file) => path.join(projectPath, file))];
}

export function runDoctor(input: { home: string; projectPath: string; exists?: Exists; env?: NodeJS.ProcessEnv }): DoctorFinding[] {
  const { home, projectPath, exists = existsSync, env = {} } = input;
  return [
    ...SERVER_ORDER.flatMap((id) => servers(id, home, projectPath, env, exists)),
    ...HOST_IDS.flatMap((id) => hookFiles(id, home, projectPath)).flatMap((file) => inspect(file, "hooks", (text) =>
      hookCommands(JSON.parse(text)).map((command) => checkLaunch(file, "hook", shellWords(command), exists)))),
  ];
}

export function formatDoctor(findings: readonly DoctorFinding[]): string {
  if (findings.length === 0) return "context-eng doctor: no context-eng launches found. Run context-eng init.";
  const mark: Record<DoctorLevel, string> = { ok: "ok   ", warn: "WARN ", error: "ERROR" };
  const problems = findings.filter((item) => item.level !== "ok").length;
  return [
    "context-eng doctor",
    ...findings.map((item) => `  ${mark[item.level]} ${item.what} in ${item.file}: ${item.message}`),
    problems === 0 ? "All launches look healthy." : `${problems} problem(s) found.`,
  ].join("\n");
}
