import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { PACKAGE_NAME } from "../constants/strings.js";
import { errorMessage } from "../lib/errors.js";
import { readOptional, writeConfigAtomically } from "../lib/fs.js";
import { type JsonObject, parseJsonObject, parseJsoncObject, plainObject, stripJsonc } from "../lib/json-config.js";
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

export function assertNever(value: never): never {
  throw new Error(`unexpected value: ${JSON.stringify(value)}`);
}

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
const toJson = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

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

/** The body lines of the Codex server table, or undefined when there is none. */
export function codexServerLines(text: string): string[] | undefined {
  const lines = text.split("\n");
  const section = codexSection(lines);
  return section === undefined ? undefined : lines.slice(section.start + 1, section.end);
}

export function upsertCodexServer(existing: string, body: readonly string[]): string {
  const block = ["[mcp_servers.context-eng]", ...body];
  const source = existing.replace(/\s+$/, "");
  if (source === "") return `${block.join("\n")}\n`;
  const lines = source.split("\n");
  const section = codexSection(lines);
  if (section === undefined) return `${source}\n\n${block.join("\n")}\n`;
  const next = [...lines.slice(0, section.start), ...block, ...lines.slice(section.end)];
  return `${next.join("\n").replace(/\n{3,}/g, "\n\n")}\n`;
}

/** What init found in a host config: our exact entry, nothing, or a different entry it must ask before replacing. */
type McpPlan = { file: string } & ({ entry: "same" } | { entry: "missing" | "different"; next: string });

function jsonPlan(file: string, server: JsonObject): McpPlan {
  const text = readOptional(file);
  const entry = mcpServerEntry(text);
  if (isDeepStrictEqual(entry, server)) return { file, entry: "same" };
  return { file, entry: entry === undefined ? "missing" : "different", next: upsertMcpJson(text, server) };
}

function codexPlan(file: string, launch: McpLaunch): McpPlan {
  const text = readOptional(file) ?? "";
  const body = [`command = ${JSON.stringify(launch.command)}`, `args = [${launch.args.map((arg) => JSON.stringify(arg)).join(", ")}]`];
  const current = codexServerLines(text)?.map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("#"));
  if (current?.length === body.length && body.every((line) => current.includes(line))) return { file, entry: "same" };
  return { file, entry: current === undefined ? "missing" : "different", next: upsertCodexServer(text, body) };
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
