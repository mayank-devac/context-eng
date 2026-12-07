import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { assertNever, errorMessage } from "../lib/errors.js";
import { formatHostReport, installHosts, type DurableRuntime } from "../hosts/harness.js";
import { promptHarnessChoice } from "../hosts/host-menu.js";
import {
  currentHookRuntime,
  installPromptReframe,
  installRecallHooks,
  validateDurableRuntime,
  validateHookRuntime,
  type HookRuntime,
} from "../hosts/hook-install.js";
import { installOpencodeCommand } from "../hosts/opencode.js";
import { installPostsessionHook } from "../hosts/postsession.js";
import { PROMPT_ENHANCE_HOOK } from "../hosts/prompt-enhance.js";
import type { RecallMode } from "../hosts/recall-hook.js";
import {
  detectHosts,
  HOST_SPECS,
  pathHasCommand,
  SETUP_HOSTS,
  type HostHit,
  type HostId,
  type InstallScope,
  type RecallHarness,
  type SetupHost,
} from "../hosts/specs.js";
import { Engine } from "../memory/engine.js";
import { existingDirectory } from "../memory/paths.js";
import { ensureTypeSafeKey, openOsKeychain } from "../retrieval/secrets.js";
import type { Command, HookSetup } from "./commands.js";
import { agentPointerBlock, updateExistingPointer, writeGlobalPointer, writePointers } from "./pointers.js";

type InitCommand = Extract<Command, { name: "init" }>;
type InitHooksCommand = Extract<Command, { name: "init-hooks" }>;
type InitPointersCommand = Extract<Command, { name: "init-pointers" }>;


const YES = /^y(?:es)?$/i;

/**
 * How init may talk to the user: `ask` (a terminal, no --yes), `yes` (--yes: take the defaults,
 * still on a terminal or not), or `headless` (no terminal, no --yes). Plain `init` changes no global
 * file when headless; `init --recall` / `--postsession` / `--prompt-reframe` were asked for explicitly, so they still
 * install into every detected host, as with `yes`.
 */
type InitMode = "ask" | "yes" | "headless";
const initMode = (yes: boolean): InitMode => (yes ? "yes" : process.stdin.isTTY === true ? "ask" : "headless");

// ── init --<host>-only ──────────────────────────────────────────────────────

export function runInitPointers(command: InitPointersCommand): void {
  for (const line of writePointers(command.hosts, agentPointerBlock(), command)) console.log(`Updated ${line}`);
}

// ── init ────────────────────────────────────────────────────────────────────

/** Plain `init`: TypeSafe key, project pointers, MCP servers, global instructions, then the optional hook wizard. */
export async function runInit(command: InitCommand): Promise<void> {
  const projectPath = existingDirectory(command.project);
  const mode = initMode(command.yes);
  // The hidden key prompt needs only a terminal; --yes on a terminal still asks for the key.
  await ensureTypeSafeKey({ store: await openOsKeychain(), interactive: process.stdin.isTTY === true });

  const engine = new Engine({ projectPath });
  try {
    const block = agentPointerBlock();
    // Without a terminal, global files change only with --yes.
    const canWriteGlobal = mode !== "headless";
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
    const selected = mode === "yes" ? installed : mode === "ask" ? await promptHarnessChoice(installed) : [];
    const runtime = durableMcpRuntime();
    if (runtime.kind === "fallback") console.log(`MCP launch uses npx: ${runtime.reason}`);
    const report = await installHosts({
      home,
      hits,
      hasCommand: pathHasCommand,
      selected,
      ...(runtime.kind === "durable" ? { durable: runtime.runtime } : {}),
      ...(mode === "ask" ? { confirmReplace: confirmServerReplacement } : {}),
    });
    // Global instructions go only to hosts whose MCP server this run registered or found in place.
    const registered = (id: HostId) => canWriteGlobal &&
      report.hosts.some((item) => item.id === id && (item.status === "unchanged" || item.status === "written"));
    if (registered("claude")) console.log(`  global Claude instructions: ${writeGlobalPointer("claude", block, { home })}`);
    if (registered("opencode")) console.log(`  global OpenCode instructions: ${writeGlobalPointer("opencode", block, { home })}`);
    console.log(formatHostReport(report));

    if (mode === "ask") await runHookWizard(command, hits);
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
  if (runtime.loader !== undefined) return { kind: "fallback", reason: "running from source through tsx; npm run init builds dist/ and writes an absolute node launch" };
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
  promptReframe: boolean;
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
    const postsession = await ask(`${setupTable(POSTSESSION_ROWS)}\nInstall it? [y/N] `);
    const promptReframe = await ask(`${setupTable(PROMPT_REFRAME_ROWS)}\nInstall it? [y/N] `);
    return { recall, postsession: YES.test(postsession.trim()), promptReframe: YES.test(promptReframe.trim()) };
  } finally {
    prompt?.close();
  }
}

type TableRow = [label: string, text: string];

const POSTSESSION_ROWS: TableRow[] = [
  ["Installs", "manual postsession saving"],
  ["Command", " /postsession "],
  ["Does", "Saves lessons from the session to memory"],
  ["Runs it?", "Only when you type the command"],
];

const PROMPT_REFRAME_ROWS: TableRow[] = [
  ["Installs", `${PROMPT_ENHANCE_HOOK.name} hook + prompt-reframe skill`],
  ["Command", "/prompt-reframe ($prompt-reframe in Codex)"],
  ["Does", "Rewrites your prompt: expert terms, checkable goal"],
  ["Runs it?", "No, it only shows you the rewrite"],
];

function setupTable(rows: readonly TableRow[]): string {
  const left = Math.max(...rows.map(([label]) => label.length));
  const right = Math.max(...rows.map(([, text]) => text.length));
  const rule = (start: string, middle: string, end: string) => `${start}${"─".repeat(left + 2)}${middle}${"─".repeat(right + 2)}${end}`;
  const body = rows.map(([label, text]) => `│ ${label.padEnd(left)} │ ${text.padEnd(right)} │`);
  return [rule("┌", "┬", "┐"), ...body, rule("└", "┴", "┘")].join("\n");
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
  await runInitHooks({ ...base, setup: { kind: "prompt-reframe", enabled: answers.promptReframe } });
}

function setupHosts(ids: readonly HostId[]): SetupHost[] {
  return ids.filter((id): id is SetupHost => (SETUP_HOSTS as readonly HostId[]).includes(id));
}

// ── init --recall / --postsession / --prompt-reframe ───────────────────────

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

  const where = { scope, home, projectPath };
  const outcomes = hosts.map((id) => installHookHost(id, setup, enabled, where, command.local));
  for (const outcome of outcomes) {
    for (const line of describeHookOutcome(outcome, setup)) console.log(line);
    if (outcome.status !== "failed" && !hasPromptHooks(outcome.id) && setup.kind === "recall" && enabled && command.local) {
      console.log("  --local does not apply to OpenCode; its /recall uses the context-eng MCP server.");
    }
  }
  // Each host's install rolls back its own files, so a failure leaves the other hosts' changes in place.
  if (outcomes.some((outcome) => outcome.status === "failed")) process.exitCode = 1;
  if (!enabled || outcomes.every((outcome) => outcome.status === "failed")) return;
  for (const line of nextSteps(setup)) console.log(line);
}

function nextSteps(setup: HookSetup): [string, string] {
  switch (setup.kind) {
    case "recall":
      return [
        "Restart the selected host. In Codex, review and trust the hook using /hooks.",
        "Manual recall: /recall <topic> in Claude or OpenCode, or $recall <topic> in Codex.",
      ];
    case "postsession":
      return [
        "Restart the selected host to load the postsession skill or command and reload any removed Stop hook.",
        "Manual saving: $postsession in Codex or /postsession in Claude or OpenCode. Requires connected, permitted memory tools; Saved is reported only after confirmed creation/promotion.",
      ];
    case "prompt-reframe":
      return [
        "Restart the selected host. In Codex, review and trust the hook using /hooks.",
        `${PROMPT_ENHANCE_HOOK.name}: ${PROMPT_ENHANCE_HOOK.description}`,
      ];
    default:
      return assertNever(setup);
  }
}

async function installedSetupHosts(home: string, yes: boolean): Promise<SetupHost[]> {
  const installed = setupHosts(installedIds(detectHosts({ home, hasCommand: pathHasCommand })));
  return initMode(yes) === "ask" ? setupHosts(await promptHarnessChoice(installed)) : installed;
}

/** One host's hook setup. A conflict in one host must not stop the hosts after it. */
type HookOutcome = { id: SetupHost } & (
  | { status: "changed"; files: string[] }
  | { status: "unchanged" }
  | { status: "failed"; error: string }
);

function installHookHost(
  id: SetupHost,
  setup: HookSetup,
  enabled: boolean,
  where: { scope: InstallScope; home: string; projectPath: string },
  local: boolean,
): HookOutcome {
  try {
    const files = hasPromptHooks(id) ? installPromptHook(id, setup, where, local) : installOpencodeCommand({ ...where, name: setup.kind, enabled });
    return files.length ? { id, status: "changed", files } : { id, status: "unchanged" };
  } catch (error) {
    return { id, status: "failed", error: errorMessage(error) };
  }
}

function describeHookOutcome(outcome: HookOutcome, setup: HookSetup): string[] {
  const { id } = outcome;
  const head = `${id} ${setup.kind}: ${modeLabel(id, setup)}`;
  switch (outcome.status) {
    case "changed": return [`${head}${commandNote(id, setup)}`, ...outcome.files.map((file) => `  ${file}`)];
    case "unchanged": return [`${head} (unchanged)${commandNote(id, setup)}`];
    case "failed": return [`${id} ${setup.kind}: failed: ${outcome.error}`];
    default: return assertNever(outcome);
  }
}

function installPromptHook(
  harness: RecallHarness,
  setup: HookSetup,
  where: { scope: InstallScope; home: string; projectPath: string },
  local: boolean,
): string[] {
  switch (setup.kind) {
    case "recall":
      return installRecallHooks({ ...where, harness, mode: setup.mode, ...(local ? { local } : {}) });
    case "postsession":
      return installPostsessionHook({ ...where, harness, enabled: setup.enabled });
    case "prompt-reframe":
      return installPromptReframe({ ...where, harness, enabled: setup.enabled });
    default:
      return assertNever(setup);
  }
}

/** What the host ends up with. OpenCode commands, postsession and prompt-reframe are always manual. */
function modeLabel(id: SetupHost, setup: HookSetup): string {
  if (setup.kind !== "recall") return setup.enabled ? "manual" : "off";
  if (setup.mode === "off") return "off";
  return hasPromptHooks(id) ? setup.mode : "manual";
}

function commandNote(id: SetupHost, setup: HookSetup): string {
  const automatic = setup.kind === "recall" && setup.mode === "automatic";
  return automatic && !hasPromptHooks(id) ? " (OpenCode has no prompt hook; installed manual /recall instead)" : "";
}
