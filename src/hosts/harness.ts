import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse as parseToml, TomlError } from "smol-toml";
import { PACKAGE_NAME } from "../constants/strings.js";
import { assertNever, errorMessage } from "../lib/errors.js";
import { readOptional, writeConfigAtomically } from "../lib/fs.js";
import { type JsonObject, parseJsonObject, parseJsoncObject, plainObject, stripJsonc, toJson } from "../lib/json-config.js";
import { HOST_SPECS, type HostHit, type HostId, type McpLaunch, opencodeConfigFile } from "./specs.js";

// `init` registers the context-eng MCP server in each selected host's config.
// Each config format has one reader (shared with doctor) and one writer.

/** An installed node binary plus the installed cli-entry.js file. */
export interface DurableRuntime { nodePath: string; entryPath: string }

export type HostOutcome =
  | { id: HostId; status: "not_installed" }
  | { id: HostId; status: "not_selected"; via: string }
  | { id: HostId; status: "failed"; via: string; error: string }
  /** kept: a different entry the user chose to keep; unchanged: ours already; written: init wrote it now. */
  | { id: HostId; status: "kept" | "unchanged" | "written"; via: string; file: string };

export interface HostReport { launch: McpLaunch; hosts: HostOutcome[] }

export const NPX_FALLBACK_WARNING =
  "warning: using npx to start context-eng; install it globally (npm i -g context-eng) and rerun init for a stable launch.";

// Prefer fixed absolute paths. npx finds the package by name starting from the
// current folder, so inside a folder whose package.json is also named
// "context-eng" it runs that folder's code instead of the installed package.
export function mcpLaunch(hasCommand: (name: string) => boolean, durable?: DurableRuntime, platform = process.platform): McpLaunch {
  if (durable !== undefined) return { command: durable.nodePath, args: [durable.entryPath, "mcp"] };
  const runner = hasCommand("pnpm") && !hasCommand("npx")
    ? { command: "pnpm", args: ["dlx", PACKAGE_NAME, "mcp"] }
    : { command: "npx", args: ["-y", PACKAGE_NAME, "mcp"] };
  // On Windows npx and pnpm are .cmd scripts, which a host cannot start without a shell.
  return platform === "win32" ? { command: "cmd", args: ["/c", runner.command, ...runner.args] } : runner;
}

const PACKAGE_RUNNER = /^(?:npx|pnpm)(?:\.cmd|\.exe|\.ps1)?$/i;
// win32 basename splits on both / and \, so it reads POSIX and Windows paths alike.
const programName = (word: string | undefined) => path.win32.basename(word ?? "");

// `cmd /c npx ...` (the wrapper Windows needs for .cmd launchers) -> `npx ...`.
// Dropping the cmd switches also keeps `/c` from counting as a rooted path on Windows.
export function unwrapCmd(words: readonly string[]): readonly string[] {
  if (!/^cmd(?:\.exe)?$/i.test(programName(words[0]))) return words;
  const run = words.findIndex((word) => /^\/[ck]$/i.test(word));
  return run === -1 ? words : words.slice(run + 1);
}

/** True when a launch (its words, command first) goes through npx or pnpm dlx, directly or via cmd /c. */
export function usesPackageRunner(launch: readonly string[]): boolean {
  const words = unwrapCmd(launch);
  return PACKAGE_RUNNER.test(programName(words[0])) || words.includes("dlx");
}

/** The file's text, or null when it is missing or blank (both mean "start a new config"). */
const nonBlank = (text: string | null) => (text !== null && text.trim() !== "" ? text : null);

/** The context-eng entry under `mcpServers` (Claude, Cursor), or undefined. */
export function mcpServerEntry(text: string | null): unknown {
  const source = nonBlank(text);
  const servers = source === null ? undefined : parseJsonObject(source, "MCP config").mcpServers;
  if (servers === undefined) return undefined;
  if (!plainObject(servers)) throw new Error("mcpServers must be a JSON object");
  return servers[PACKAGE_NAME];
}

export function upsertMcpJson(existing: string | null, server: JsonObject): string {
  const source = nonBlank(existing);
  const root = source === null ? {} : parseJsonObject(source, "MCP config");
  const servers = plainObject(root.mcpServers) ? root.mcpServers : {};
  return toJson({ ...root, mcpServers: { ...servers, [PACKAGE_NAME]: server } });
}

/** True when `mcp.servers` is the V2 server map, not a legacy server that happens to be named "servers". */
function hasV2Servers(mcp: JsonObject): mcp is JsonObject & { servers: JsonObject } {
  return plainObject(mcp.servers) && typeof mcp.servers.type !== "string";
}

function opencodeMcp(root: JsonObject): JsonObject | undefined {
  const { mcp } = root;
  if (mcp === undefined || plainObject(mcp)) return mcp;
  throw new Error("mcp must be a JSON object");
}

/** The context-eng entry OpenCode would load (V2 `mcp.servers` first, then the legacy direct entry), or undefined. */
export function opencodeServerEntry(text: string | null): unknown {
  const source = nonBlank(text);
  const mcp = source === null ? undefined : opencodeMcp(parseJsoncObject(source, "OpenCode config"));
  if (mcp === undefined) return undefined;
  if (hasV2Servers(mcp) && mcp.servers[PACKAGE_NAME] !== undefined) return mcp.servers[PACKAGE_NAME];
  return mcp[PACKAGE_NAME];
}

/**
 * Writes the server where this file already keeps servers: into a V2 `mcp.servers`
 * map (dropping any legacy duplicate), else as the legacy direct `mcp.<name>`
 * entry, which OpenCode V1 reads and V2 still accepts and migrates.
 */
export function upsertOpencodeJson(existing: string | null, server: JsonObject): string {
  const source = nonBlank(existing);
  const root = source === null ? { $schema: "https://opencode.ai/config.json" } : parseJsonObject(source, "OpenCode config");
  const mcp: JsonObject = { ...opencodeMcp(root) };
  if (hasV2Servers(mcp)) {
    mcp.servers = { ...mcp.servers, [PACKAGE_NAME]: server };
    delete mcp[PACKAGE_NAME];
  } else {
    mcp[PACKAGE_NAME] = server;
  }
  return toJson({ ...root, mcp });
}

const CODEX_HEADER = /^\[\s*mcp_servers\s*\.\s*(?:context-eng|"context-eng"|'context-eng')\s*\](?:\s*#.*)?$/;

/** Line indexes of the `[mcp_servers.context-eng]` table: its header and the first line after it. */
function codexSection(lines: readonly string[]): { start: number; end: number } | undefined {
  const start = lines.findIndex((line) => CODEX_HEADER.test(line.trim()));
  if (start === -1) return undefined;
  const end = lines.findIndex((line, index) => index > start && /^\s*\[/.test(line));
  return { start, end: end === -1 ? lines.length : end };
}

/**
 * Codex's context-eng server as Codex reads it. Parsing handles every TOML spelling (multi-line
 * arrays, literal strings, \U escapes); writes stay line-based to keep the user's comments.
 */
export type CodexServerRead =
  | { kind: "absent" }
  /** inPlace: init's line-based writer can find the table (not an inline table or dotted keys). */
  /** settings: every key besides command and args (env, startup_timeout_sec, tools, ...). */
  | { kind: "found"; command: string; args: string[]; settings: Record<string, unknown>; inPlace: boolean }
  | { kind: "unreadable"; reason: string };

export function readCodexServer(text: string): CodexServerRead {
  let root: Record<string, unknown>;
  try {
    root = parseToml(text);
  } catch (error) {
    // Line and column only: the parser's message quotes the file, which can hold env secrets.
    return { kind: "unreadable", reason: error instanceof TomlError ? `invalid TOML at line ${error.line}` : "invalid TOML" };
  }
  const servers = root.mcp_servers;
  const entry = plainObject(servers) ? servers[PACKAGE_NAME] : undefined;
  if (entry === undefined) return { kind: "absent" };
  if (!plainObject(entry)) return { kind: "unreadable", reason: `mcp_servers.${PACKAGE_NAME} is not a table` };
  const { command, args = [], ...settings } = entry;
  if (typeof command !== "string") return { kind: "unreadable", reason: "command is not a string" };
  if (!Array.isArray(args) || !args.every((arg): arg is string => typeof arg === "string")) {
    return { kind: "unreadable", reason: "args is not a list of strings" };
  }
  return { kind: "found", command, args, settings, inPlace: codexSection(text.split("\n")) !== undefined };
}

/**
 * Replaces only `command` and `args` in our table. Every other line in it stays: env (which can
 * point CONTEXT_ENG_HOME elsewhere), startup_timeout_sec, comments.
 */
export function upsertCodexServer(existing: string, body: readonly string[]): string {
  const header = "[mcp_servers.context-eng]";
  const source = existing.replace(/\s+$/, "");
  if (source === "") return `${[header, ...body].join("\n")}\n`;
  const lines = source.split("\n");
  const section = codexSection(lines);
  if (section === undefined) return `${source}\n\n${[header, ...body].join("\n")}\n`;
  const kept = withoutLaunchKeys(lines.slice(section.start + 1, section.end));
  const next = [...lines.slice(0, section.start), header, ...body, ...kept, ...lines.slice(section.end)];
  return `${next.join("\n").replace(/\n{3,}/g, "\n\n")}\n`;
}

const LAUNCH_KEY = /^\s*(?:command|args|"command"|"args"|'command'|'args')\s*=/;

/** Where a TOML value scan stands at the end of a line. */
type ValueScan =
  | { kind: "complete" }
  | { kind: "array"; depth: number }
  | { kind: "multilineString"; quote: '"""' | "'''"; depth: number };

/** Table body lines minus `command` and `args`, including values that span lines. */
function withoutLaunchKeys(body: readonly string[]): string[] {
  const kept: string[] = [];
  let scan: ValueScan = { kind: "complete" };
  for (const line of body) {
    if (scan.kind !== "complete") {
      scan = scanValue(line, scan);
    } else if (LAUNCH_KEY.test(line)) {
      scan = scanValue(line.slice(line.indexOf("=") + 1), { kind: "array", depth: 0 });
    } else {
      kept.push(line);
    }
  }
  return kept;
}

/** Tracks open brackets and multi-line strings through one line, skipping strings and comments. */
function scanValue(text: string, start: Exclude<ValueScan, { kind: "complete" }>): ValueScan {
  let depth = start.depth;
  let quote = start.kind === "multilineString" ? start.quote : undefined;
  for (let index = 0; index < text.length; index += 1) {
    if (quote !== undefined) {
      if (quote === '"""' && text[index] === "\\") { index += 1; continue; }
      if (text.startsWith(quote, index)) { index += 2; quote = undefined; }
      continue;
    }
    const char = text[index];
    if (text.startsWith('"""', index) || text.startsWith("'''", index)) { quote = text.slice(index, index + 3) as '"""' | "'''"; index += 2; }
    else if (char === '"') index = closingQuote(text, index, '"');
    else if (char === "'") index = closingQuote(text, index, "'");
    else if (char === "#") break;
    else if (char === "[") depth += 1;
    else if (char === "]") depth -= 1;
  }
  if (quote !== undefined) return { kind: "multilineString", quote, depth };
  return depth > 0 ? { kind: "array", depth } : { kind: "complete" };
}

/** Index of the quote that closes a one-line string opened at `open` (basic strings allow escapes). */
function closingQuote(text: string, open: number, quote: '"' | "'"): number {
  for (let index = open + 1; index < text.length; index += 1) {
    if (quote === '"' && text[index] === "\\") index += 1;
    else if (text[index] === quote) return index;
  }
  return text.length;
}

/** What init found in a host config: our exact entry, nothing, or a different entry it must ask before replacing. */
type McpPlan = { file: string } & ({ entry: "same" } | { entry: "missing" | "different"; next: string });

function jsonPlan(file: string, server: JsonObject): McpPlan {
  const text = readOptional(file);
  const entry = mcpServerEntry(text);
  // Only the launch is init's; settings such as env belong to the user. A remote entry shares nothing with a launch.
  const local = plainObject(entry) && typeof entry.command === "string" ? entry : {};
  const merged = { ...local, ...server };
  if (isDeepStrictEqual(entry, merged)) return { file, entry: "same" };
  return { file, entry: entry === undefined ? "missing" : "different", next: upsertMcpJson(text, merged) };
}

function codexPlan(file: string, launch: McpLaunch): McpPlan {
  const text = readOptional(file) ?? "";
  const body = [`command = ${JSON.stringify(launch.command)}`, `args = [${launch.args.map((arg) => JSON.stringify(arg)).join(", ")}]`];
  const current = readCodexServer(text);
  switch (current.kind) {
    case "absent":
      return { file, entry: "missing", next: upsertCodexServer(text, body) };
    case "unreadable":
      // Writing into a file Codex cannot load either would only hide the problem.
      throw new Error(`${current.reason}; fix the file, then rerun init`);
    case "found":
      if (current.command === launch.command && isDeepStrictEqual(current.args, launch.args)) return { file, entry: "same" };
      // Appending a [mcp_servers.context-eng] table next to an inline table or dotted keys would define it twice.
      if (!current.inPlace) throw new Error(`${PACKAGE_NAME} is set as an inline table or dotted keys; replace it by hand with:\n${body.join("\n")}`);
      return { file, entry: "different", next: verifiedCodexRewrite(text, body, launch, current.settings) };
    default:
      return assertNever(current);
  }
}

/** The line-based rewrite, checked by parsing it back: a wrong guess must never reach the file. */
function verifiedCodexRewrite(text: string, body: readonly string[], launch: McpLaunch, settings: Record<string, unknown>): string {
  const next = upsertCodexServer(text, body);
  const after = readCodexServer(next);
  const intact = after.kind === "found" && after.command === launch.command
    && isDeepStrictEqual(after.args, launch.args) && isDeepStrictEqual(after.settings, settings);
  if (!intact) throw new Error(`could not update ${PACKAGE_NAME} in place without changing its other settings; set it by hand to:\n${body.join("\n")}`);
  return next;
}

function opencodePlan(file: string, launch: McpLaunch): McpPlan {
  const server = { type: "local", command: [launch.command, ...launch.args] };
  const text = readOptional(file);
  const entry = opencodeServerEntry(text);
  // Only the launch is init's; settings such as disabled, timeout or environment belong to the user.
  const local = plainObject(entry) && entry.type === "local" ? entry : undefined;
  if (local !== undefined && isDeepStrictEqual(local.command, server.command)) return { file, entry: "same" };
  // OpenCode allows comments and trailing commas in .json and .jsonc alike;
  // rewriting the file would delete them, so ask for a hand edit instead.
  if (text !== null && stripJsonc(text) !== text) {
    throw new Error("config has comments or trailing commas, which init would delete; add the server by hand under " +
      `"mcp": ${JSON.stringify({ [PACKAGE_NAME]: server })}`);
  }
  return { file, entry: entry === undefined ? "missing" : "different", next: upsertOpencodeJson(text, { ...local, ...server }) };
}

function mcpPlan(id: HostId, home: string, launch: McpLaunch, env: NodeJS.ProcessEnv | undefined): McpPlan {
  const mcp = HOST_SPECS[id].mcp;
  switch (mcp.format) {
    case "json": return jsonPlan(path.join(home, mcp.file), mcp.server(launch));
    case "toml": return codexPlan(path.join(home, mcp.file), launch);
    case "opencode": return opencodePlan(opencodeConfigFile(home, env), launch);
    default: return assertNever(mcp);
  }
}

interface InstallInput {
  home: string;
  hits: readonly HostHit[];
  selected: readonly HostId[];
  hasCommand: (name: string) => boolean;
  confirmReplace?: (id: HostId, file: string) => Promise<boolean> | boolean;
  durable?: DurableRuntime;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}

/** Registers the MCP server in every detected, selected host. A failure in one host does not stop the others. */
export async function installHosts(input: InstallInput): Promise<HostReport> {
  const launch = mcpLaunch(input.hasCommand, input.durable, input.platform);
  const hosts: HostOutcome[] = [];
  // One at a time: confirmReplace may prompt on the terminal.
  for (const hit of input.hits) hosts.push(await installHost(hit, launch, input));
  return { launch, hosts };
}

async function installHost(hit: HostHit, launch: McpLaunch, input: InstallInput): Promise<HostOutcome> {
  if (!hit.installed) return { id: hit.id, status: "not_installed" };
  const { id, via } = hit;
  if (!input.selected.includes(id)) return { id, via, status: "not_selected" };
  try {
    const plan = mcpPlan(id, input.home, launch, input.env);
    if (plan.entry === "same") return { id, via, status: "unchanged", file: plan.file };
    const replace = plan.entry === "missing" || await input.confirmReplace?.(id, plan.file) === true;
    if (!replace) return { id, via, status: "kept", file: plan.file };
    writeConfigAtomically(plan.file, plan.next);
    return { id, via, status: "written", file: plan.file };
  } catch (error) {
    return { id, via, status: "failed", error: errorMessage(error) };
  }
}

function describeOutcome(item: HostOutcome): string {
  switch (item.status) {
    case "not_installed": return "not installed";
    case "not_selected": return `installed (${item.via}) - not selected`;
    case "failed": return `installed (${item.via}) - ${item.error}`;
    case "kept": return `installed (${item.via}) - kept existing setup in ${item.file}`;
    case "unchanged": return `installed (${item.via}) - already configured in ${item.file}`;
    case "written": return `installed (${item.via}) -> ${item.file}`;
    default: return assertNever(item);
  }
}

export function formatHostReport(report: HostReport): string {
  return [
    "Harnesses",
    ...report.hosts.map((item) => `  ${item.id}: ${describeOutcome(item)}`),
    `  server: ${report.launch.command} ${report.launch.args.join(" ")}`,
    ...(usesPackageRunner([report.launch.command, ...report.launch.args]) ? [NPX_FALLBACK_WARNING] : []),
  ].join("\n");
}
