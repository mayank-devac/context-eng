import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MARKER_END, MARKER_START } from "../constants/strings.js";
import { readOptional } from "../lib/fs.js";
import { readPrompt } from "../lib/package-root.js";
import { HOST_SPECS, opencodeRulesFile } from "../hosts/specs.js";
import { resolveProjectPath } from "../memory/paths.js";
import type { ScopeChoice } from "../memory/categories.js";
import type { PointerHost } from "./commands.js";

// The "pointer" is the marked instructions block init writes into each host's
// rules file (AGENTS.md, CLAUDE.md, Cursor .mdc rules). Where each host keeps
// that file is HOST_SPECS[id].rules.

const CURSOR_FRONTMATTER = `---
description: Use context-eng MCP memory tools for local project memory.
alwaysApply: true
---
`;
const FRONTMATTER = /^---\n[\s\S]*?\n---\n/;

/** The instructions block from system_prompts/AGENTS.md, with MCP tool names. */
export function agentPointerBlock(): string {
  const raw = readPrompt("AGENTS.md");
  const block = markedBlock(raw);
  const inner = block === undefined ? raw : raw.slice(block.from + MARKER_START.length, block.to - MARKER_END.length);
  const toolNames = inner.replace(/memory\.(search|create|delete|edit|map|promote|demote)\b/g, "memory_$1").trim();
  return `${MARKER_START}\n${toolNames}\n${MARKER_END}\n`;
}

/**
 * Where our block sits: the first end marker that closes a start marker, paired with the
 * nearest start before it. Stray markers in the user's text (a lone start, an end before
 * any start) are skipped, so they are never taken for our block.
 */
function markedBlock(text: string): { from: number; to: number } | undefined {
  let open: number | undefined;
  let at = 0;
  for (;;) {
    const end = text.indexOf(MARKER_END, at);
    if (end === -1) return undefined;
    const start = text.indexOf(MARKER_START, at);
    if (start !== -1 && start < end) {
      open = start;
      at = start + MARKER_START.length;
    } else if (open !== undefined) {
      return { from: open, to: end + MARKER_END.length };
    } else {
      at = end + MARKER_END.length;
    }
  }
}

/** Invariant 8: replaces our block (or appends one); idempotent, and text outside the block is kept. */
export function upsertMarkedBlock(existing: string | null, block: string): string {
  const unit = block.trimEnd();
  if (existing === null || existing.trim() === "") return `${unit}\n`;
  const found = markedBlock(existing);
  if (found === undefined) return `${existing.replace(/\s+$/, "")}\n\n${unit}\n`;
  const out = `${existing.slice(0, found.from)}${unit}${existing.slice(found.to)}`;
  return out.endsWith("\n") ? out : `${out}\n`;
}

/** Cursor rules need frontmatter: keep the file's own, or add ours, then one blank line, then the body. */
function withFrontmatter(existing: string | null, block: string): string {
  const head = existing === null ? undefined : FRONTMATTER.exec(existing)?.[0];
  const body = (existing ?? "").slice(head?.length ?? 0).replace(/^\n/, "");
  return `${head ?? CURSOR_FRONTMATTER}\n${upsertMarkedBlock(body.trim() === "" ? null : body, block)}`;
}

/** Writes the block into `file`, creating its folder. Returns the file. */
export function writePointerFile(block: string, file: string, frontmatter = false): string {
  mkdirSync(path.dirname(file), { recursive: true });
  const existing = readOptional(file);
  writeFileSync(file, frontmatter ? withFrontmatter(existing, block) : upsertMarkedBlock(existing, block), "utf8");
  return file;
}

/** Updates `file` only when it already exists. */
export function updateExistingPointer(file: string, block: string): boolean {
  if (readOptional(file) === null) return false;
  writePointerFile(block, file);
  return true;
}

interface PointerPlace { home?: string; env?: NodeJS.ProcessEnv }

/** Writes `host`'s global instructions file. Returns the line init prints for it. */
export function writeGlobalPointer(host: PointerHost, block: string, place: PointerPlace = {}): string {
  const home = place.home ?? os.homedir();
  const env = place.env ?? process.env;
  const { rules } = HOST_SPECS[host];
  // OpenCode's file depends on what exists, so read it before writing.
  const opencode = host === "opencode" ? opencodeRulesFile(home, env) : undefined;
  const file = writePointerFile(block, rules.global(home, env), "frontmatter" in rules && rules.frontmatter);
  if (!opencode?.claudeFallback) return file;
  return `${file} (OpenCode reads it while ${opencode.agentsFile} is absent; Claude Code reads it too. ` +
    "If you create that AGENTS.md later, rerun context-eng init --opencode-only)";
}

/** `init --<host>-only`: the global and/or project rules file of each host. Returns the lines to print. */
export function writePointers(
  hosts: readonly PointerHost[],
  block: string,
  options: { scope: ScopeChoice; project: string | undefined } & PointerPlace,
): string[] {
  return hosts.flatMap((host) => {
    const { rules } = HOST_SPECS[host];
    // Hosts without project rules (Codex, OpenCode) only have the global file.
    if (!("project" in rules)) return [writeGlobalPointer(host, block, options)];
    const written: string[] = [];
    if (options.scope !== "project") written.push(writeGlobalPointer(host, block, options));
    if (options.scope !== "global") {
      if (options.project === undefined) throw new Error("scope project or both requires --project <path>");
      const file = path.join(resolveProjectPath(options.project), rules.project);
      written.push(writePointerFile(block, file, "frontmatter" in rules && rules.frontmatter));
    }
    return written;
  });
}
