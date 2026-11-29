import { statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { errorMessage } from "../lib/errors.js";
import { isMissingFile } from "../lib/fs.js";
import { formatHostReport, installHosts, type DurableRuntime } from "../hosts/harness.js";
import { promptHarnessChoice } from "../hosts/host-menu.js";
import {
  currentHookRuntime,
  installRecallHooks,
  validateDurableRuntime,
  validateHookRuntime,
  type HookRuntime,
} from "../hosts/hook-install.js";
import { installOpencodeCommand } from "../hosts/opencode.js";
import { installPostsessionHook } from "../hosts/postsession.js";
import type { RecallHarness, RecallMode } from "../hosts/recall-hook.js";
import { detectHosts, HOST_SPECS, pathHasCommand, type HostHit, type HostId } from "../hosts/specs.js";
import { Engine } from "../memory/engine.js";
import { resolveProjectPath } from "../memory/paths.js";
import { ensureTypeSafeKey, openOsKeychain } from "../retrieval/secrets.js";
import type { Command, HookSetup, SetupHost } from "./commands.js";
import { agentPointerBlock, updateExistingPointer, writeGlobalPointer, writePointers } from "./pointers.js";

type InitCommand = Extract<Command, { name: "init" }>;
type InitHooksCommand = Extract<Command, { name: "init-hooks" }>;
type InitPointersCommand = Extract<Command, { name: "init-pointers" }>;

/** Hosts `init --recall` / `--postsession` can set up: those with prompt hooks, plus OpenCode's commands. */
const SETUP_HOSTS: readonly SetupHost[] = ["claude", "codex", "opencode"];

const YES = /^y(?:es)?$/i;

/** A terminal user who did not pass --yes can be asked questions. */
const canAsk = (yes: boolean) => process.stdin.isTTY === true && !yes;

/** Resolves `project` (or CONTEXT_ENG_PROJECT, or the working directory) and checks it is a directory. */
export function existingDirectory(project: string | undefined, message: (resolved: string) => string): string {
  const resolved = resolveProjectPath(project);
  try {
    if (statSync(resolved).isDirectory()) return resolved;
  } catch (error) {
    if (!isMissingFile(error)) throw error;
  }
  throw new Error(message(resolved));
}

// ── init --<host>-only ──────────────────────────────────────────────────────

export function runInitPointers(command: InitPointersCommand): void {
  for (const line of writePointers(command.hosts, agentPointerBlock(), command)) console.log(`Updated ${line}`);
}

// ── init ────────────────────────────────────────────────────────────────────

/** Plain `init`: TypeSafe key, project pointers, MCP servers, global instructions, then the optional hook wizard. */
export async function runInit(command: InitCommand): Promise<void> {
  const projectPath = existingDirectory(command.project, (resolved) => `project path must be an existing directory: ${resolved}`);
  const interactive = canAsk(command.yes);
  await ensureTypeSafeKey({ store: await openOsKeychain(), interactive: process.stdin.isTTY === true });

  const engine = new Engine({ projectPath });
  try {
    const block = agentPointerBlock();
    // Without a terminal, global files change only with --yes.
    const canWriteGlobal = process.stdin.isTTY === true || command.yes;
    const projectAgents = path.join(engine.layout.projectPath, "AGENTS.md");
    const projectClaude = path.join(engine.layout.projectPath, "CLAUDE.md");
    const codexAgents = canWriteGlobal ? writeGlobalPointer("codex", block) : undefined;
    const agentsUpdated = updateExistingPointer(projectAgents, block);
    const claudeUpdated = updateExistingPointer(projectClaude, block);
    console.log("");
    console.log("Agent pointers");
    if (agentsUpdated) console.log(`  project AGENTS.md: ${projectAgents}`);
    if (claudeUpdated) console.log(`  project CLAUDE.md: ${projectClaude}`);
    if (codexAgents) console.log(`  codex AGENTS.md: ${codexAgents}`);
    console.log("");
    console.log("Data layout");
    console.log(`  home: ${engine.layout.home}`);
    console.log(`  projectDir: ${engine.layout.projectDir}`);
    console.log(`  projectKey: ${engine.layout.projectKey}`);
    console.log("");

    const home = os.homedir();
    const hits = detectHosts({ home, hasCommand: pathHasCommand });
    const installed = installedIds(hits);
    const selected = command.yes ? installed : process.stdin.isTTY === true ? await promptHarnessChoice(installed) : [];
    const runtime = durableMcpRuntime();
    if (runtime.kind === "fallback") console.log(`MCP launch uses npx: ${runtime.reason}`);
    const report = await installHosts({
      home,
      hits,
      hasCommand: pathHasCommand,
      selected,
      ...(runtime.kind === "durable" ? { durable: runtime.runtime } : {}),
      ...(interactive ? { confirmReplace: confirmServerReplacement } : {}),
    });
    // Global instructions go only to hosts whose MCP server this run registered or found in place.
    const registered = (id: HostId) => canWriteGlobal &&
      report.hosts.some((item) => item.id === id && (item.status === "unchanged" || item.status === "written"));
    if (registered("claude")) console.log(`  global Claude instructions: ${writeGlobalPointer("claude", block, { home })}`);
    if (registered("opencode")) console.log(`  global OpenCode instructions: ${writeGlobalPointer("opencode", block, { home })}`);
    console.log(formatHostReport(report));

    if (interactive) await runHookWizard(command, hits);
    else console.log("For prompt-box memory recall, run context-eng init --recall manual or --recall automatic.");
  } finally {
    engine.close();
  }
}

function installedIds(hits: readonly HostHit[]): HostId[] {
  return hits.flatMap((hit) => (hit.installed ? [hit.id] : []));
}

/** The installed node + cli-entry.js when this run is a stable install; otherwise why init falls back to npx. */
function durableMcpRuntime(): { kind: "durable"; runtime: DurableRuntime } | { kind: "fallback"; reason: string } {
  const runtime = currentHookRuntime();
  if (runtime.loader !== undefined) return { kind: "fallback", reason: "running from source through tsx" };
  try {
    validateDurableRuntime(runtime);
  } catch (error) {
    return { kind: "fallback", reason: errorMessage(error) };
  }
  return { kind: "durable", runtime: { nodePath: runtime.nodePath, entryPath: runtime.entryPath } };
}

async function confirmServerReplacement(id: HostId, file: string): Promise<boolean> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await prompt.question(`${id} already has a different context-eng server in ${file}. Replace it? [y/N] `);
    return YES.test(answer.trim());
  } catch (error) {
    // stdin closed (Ctrl+D) or aborted: no answer is a no.
    console.log(`No answer (${errorMessage(error)}); keeping the existing server.`);
    return false;
  } finally {
    prompt.close();
  }
}

// ── hook wizard (interactive plain init) ────────────────────────────────────

export interface HookWizardAnswers {
  recall: RecallMode;
  postsession: boolean;
}

const RECALL_ANSWERS: Record<string, RecallMode> = {
  "": "manual", m: "manual", manual: "manual", a: "automatic", automatic: "automatic", o: "off", off: "off",
};

/** Asks whether to install prompt-box hooks and which; undefined when skipped or declined. */
export async function promptHookSetup(
  options: { ask?: (question: string) => Promise<string>; log?: (line: string) => void; runtime?: HookRuntime } = {},
): Promise<HookWizardAnswers | undefined> {
  const log = options.log ?? ((line: string) => process.stdout.write(`${line}\n`));
  try {
    validateHookRuntime(options.runtime ?? currentHookRuntime());
  } catch (error) {
    log(`Prompt-box hook setup skipped: ${errorMessage(error)}`);
    if (process.platform !== "win32") {
      log("For a durable installation, run npm install -g context-eng, then context-eng init to choose your hooks.");
    }
    return undefined;
  }
  const prompt = options.ask === undefined ? createInterface({ input: process.stdin, output: process.stdout }) : undefined;
  const ask = options.ask ?? ((question: string) => prompt!.question(question));
  try {
    if (!YES.test((await ask("Install prompt-box hooks? [y/N] ")).trim())) return undefined;
    let recall: RecallMode | undefined;
    while (recall === undefined) {
      const answer = (await ask("Recall mode: [m]anual, [a]utomatic, or [o]ff (default: manual) ")).trim().toLowerCase();
      recall = Object.hasOwn(RECALL_ANSWERS, answer) ? RECALL_ANSWERS[answer] : undefined;
      if (recall === undefined) log("Choose manual, automatic, or off.");
    }
    // 031d00d: the question ends in a space so the answer is not glued to it.
    const postsession = await ask("Install manual postsession saving ($postsession in Codex, /postsession in Claude or OpenCode)? [y/N] ");
    return { recall, postsession: YES.test(postsession.trim()) };
  } finally {
    prompt?.close();
  }
}

async function runHookWizard(command: InitCommand, hits: readonly HostHit[]): Promise<void> {
  const answers = await promptHookSetup();
  if (!answers) return;
  const hosts = setupHosts(await promptHarnessChoice(setupHosts(installedIds(hits))));
  if (!hosts.length) {
    console.log("No prompt-box hook host selected; skipped hook setup.");
    return;
  }
  const base = { name: "init-hooks", hosts, scope: "global", project: command.project, local: false, yes: false, notices: [] } as const;
  await runInitHooks({ ...base, setup: { kind: "recall", mode: answers.recall } });
  await runInitHooks({ ...base, setup: { kind: "postsession", enabled: answers.postsession } });
}

function setupHosts(ids: readonly HostId[]): SetupHost[] {
  return ids.filter((id): id is SetupHost => (SETUP_HOSTS as readonly HostId[]).includes(id));
}

// ── init --recall / --postsession ───────────────────────────────────────────

/** True for hosts that take shell prompt hooks (Claude Code, Codex), read from HOST_SPECS. */
function hasPromptHooks(id: SetupHost): id is RecallHarness {
  return HOST_SPECS[id].memory.kind === "hooks";
}

export async function runInitHooks(command: InitHooksCommand): Promise<void> {
  for (const notice of command.notices) console.log(notice);
  const projectPath = existingDirectory(command.project, () => "hook setup requires an existing project directory");
  const { setup, scope } = command;
  const enabled = setup.kind === "recall" ? setup.mode !== "off" : setup.enabled;
  const home = os.homedir();
  const hosts = command.hosts ?? (enabled ? await installedSetupHosts(home, command.yes) : SETUP_HOSTS);
  if (!hosts.length) throw new Error("No hook host selected. Use --harness claude, codex, or opencode.");

  for (const id of hosts) {
    const where = { scope, home, projectPath };
    const files = hasPromptHooks(id) ? installPromptHook(id, setup, where, command.local) : installOpencodeCommand({ ...where, name: setup.kind, enabled });
    console.log(`${id} ${setup.kind}: ${modeLabel(id, setup)}${files.length ? "" : " (unchanged)"}${commandNote(id, setup)}`);
    for (const file of files) console.log(`  ${file}`);
    if (!hasPromptHooks(id) && setup.kind === "recall" && enabled && command.local) {
      console.log("  --local does not apply to OpenCode; its /recall uses the context-eng MCP server.");
    }
  }
  if (!enabled) return;
  console.log(setup.kind === "recall"
    ? "Restart the selected host. In Codex, review and trust the hook using /hooks."
    : "Restart the selected host to load the postsession skill or command and reload any removed Stop hook.");
  console.log(setup.kind === "recall"
    ? "Manual recall: /recall <topic> in Claude or OpenCode, or $recall <topic> in Codex."
    : "Manual saving: $postsession in Codex or /postsession in Claude or OpenCode. Requires connected, permitted memory tools; Saved is reported only after confirmed creation/promotion.");
}

async function installedSetupHosts(home: string, yes: boolean): Promise<SetupHost[]> {
  const installed = setupHosts(installedIds(detectHosts({ home, hasCommand: pathHasCommand })));
  return canAsk(yes) ? setupHosts(await promptHarnessChoice(installed)) : installed;
}

function installPromptHook(
  harness: RecallHarness,
  setup: HookSetup,
  where: { scope: "global" | "project"; home: string; projectPath: string },
  local: boolean,
): string[] {
  switch (setup.kind) {
    case "recall":
      return installRecallHooks({ ...where, harness, mode: setup.mode, ...(local ? { local } : {}) });
    case "postsession":
      return installPostsessionHook({ ...where, harness, enabled: setup.enabled });
  }
}

/** What the host ends up with. OpenCode commands and postsession are always manual. */
function modeLabel(id: SetupHost, setup: HookSetup): string {
  if (setup.kind === "postsession") return setup.enabled ? "manual" : "off";
  if (setup.mode === "off") return "off";
  return hasPromptHooks(id) ? setup.mode : "manual";
}

function commandNote(id: SetupHost, setup: HookSetup): string {
  const automatic = setup.kind === "recall" && setup.mode === "automatic";
  return automatic && !hasPromptHooks(id) ? " (OpenCode has no prompt hook; installed manual /recall instead)" : "";
}
