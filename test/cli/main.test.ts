import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

// A command file without "#!" is read by sh as a shell script. Our usage text
// has lines like "context-eng mcp ...", so sh would start copies of itself.
describe("bin safety", () => {
  const root = path.resolve(import.meta.dirname, "../..");
  const source = (dist: string): string =>
    path.join(root, dist.replace(/^(?:\.\/)?dist\//, "src/").replace(/\.js$/, ".ts"));

  it("starts every possible command file with a node shebang", () => {
    for (const file of ["src/cli-entry.ts", "src/cli/main.ts"]) {
      expect(readFileSync(path.join(root, file), "utf8").split("\n")[0]).toBe("#!/usr/bin/env node");
    }
  });

  it("points every package.json bin at a source file with a shebang", () => {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { bin: Record<string, string> };
    for (const target of Object.values(pkg.bin)) {
      expect(readFileSync(source(target), "utf8").startsWith("#!")).toBe(true);
    }
  });

  // Under tsx, init falls back to an `npx -y context-eng mcp` launch, which runs
  // the registry copy (or the cwd's package) instead of this checkout.
  it("runs npm run init from the built entry, not through tsx", () => {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts.init).toBe("npm run build && node dist/cli-entry.js init");
  });

  // tsc writes dist/cli-entry.js as 0644; an npx or npm-link launch of the bin
  // then fails with "Permission denied" until the build marks it executable.
  it("marks the built bin executable", () => {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts.build).toMatch(/chmodSync\('dist\/cli-entry\.js', 0o755\)/);
  });
});
import { parseCommand } from "../../src/cli/commands.js";
import { promptHookSetup, runInitHooks } from "../../src/cli/init.js";
import {
  agentPointerBlock,
  updateExistingPointer,
  upsertMarkedBlock,
  writeGlobalPointer,
  writePointers,
} from "../../src/cli/pointers.js";
import { opencodeRulesFile } from "../../src/hosts/specs.js";
import { resolveProjectPath } from "../../src/memory/paths.js";

const BLOCK = `<!-- context-eng:start -->
Use the memory MCP tools.
<!-- context-eng:end -->`;

async function hookPrompt(answers: string) {
  const pending = answers.split("\n");
  const result = await promptHookSetup({ ask: () => Promise.resolve(pending.shift() ?? "") });
  return { result };
}

describe.skipIf(process.platform === "win32")("promptHookSetup", () => {
  it.each(["_npx", "dlx"])("skips the wizard for a temporary %s runtime before asking any questions", async (cache) => {
    const messages: string[] = [];
    let questions = 0;
    const result = await promptHookSetup({
      runtime: { nodePath: process.execPath, entryPath: path.join(os.tmpdir(), cache, "package/cli-entry.js") },
      ask: async () => { questions += 1; return "yes"; },
      log: (line) => messages.push(line),
    });
    expect(result).toBeUndefined();
    expect(questions).toBe(0);
    expect(messages.join("\n")).toContain("temporary package cache");
    expect(messages.join("\n")).toContain("npm install -g context-eng");
    expect(messages.join("\n")).toContain("context-eng init to choose your hooks");
  });

  it("collects recall, post-session and prompt-enhance choices after hook installation is accepted", async () => {
    const questions: string[] = [];
    const pending = ["yes", "automatic", "yes", "y"];
    const result = await promptHookSetup({ ask: async (question) => { questions.push(question); return pending.shift()!; } });
    expect(questions.at(-2)).toContain("manual postsession");
    expect(questions.at(-2)).toContain("$postsession");
    expect(questions.at(-2)!.split("\n").at(-1)).toBe("Install it? [y/N] ");
    // The hook is offered by name with its description, so the user knows what it does before saying yes.
    expect(questions.at(-1)).toContain("prompt-enhance hook");
    expect(questions.at(-1)).toContain("/prompt-reframe");
    // The table comes first; the question is the last line, where the cursor waits.
    expect(questions.at(-1)!.split("\n").at(-1)).toBe("Install it? [y/N] ");
    expect(result).toEqual({ recall: "automatic", postsession: true, promptReframe: true });
  });

  it("does not configure hooks when installation is declined", async () => {
    const { result } = await hookPrompt("no\n");
    expect(result).toBeUndefined();
  });
});

describe("upsertMarkedBlock", () => {
  it("creates a file that contains only the marked pointer", () => {
    expect(upsertMarkedBlock(null, BLOCK)).toBe(`${BLOCK}\n`);
    expect(upsertMarkedBlock("   ", BLOCK)).toBe(`${BLOCK}\n`);
  });

  it("replaces an existing marked block and leaves the rest of the file", () => {
    const existing = `# Agents\n\nHello.\n${BLOCK}\nKeep me.\n`;
    const next = `<!-- context-eng:start -->\nNew pointer.\n<!-- context-eng:end -->`;
    expect(upsertMarkedBlock(existing, next)).toBe(
      `# Agents\n\nHello.\n${next}\nKeep me.\n`,
    );
  });

  it("appends the block when the file has no markers", () => {
    expect(upsertMarkedBlock("# Agents\n\nHello.\n", BLOCK)).toBe(
      `# Agents\n\nHello.\n\n${BLOCK}\n`,
    );
  });
});

describe("updateExistingPointer", () => {
  it("edits an existing file and does not create a missing one", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "context-eng-pointer-"));
    const existing = path.join(dir, "AGENTS.md");
    const missing = path.join(dir, "CLAUDE.md");
    writeFileSync(existing, "# Keep\n\nHello.\n", "utf8");

    expect(updateExistingPointer(existing, BLOCK)).toBe(true);
    expect(updateExistingPointer(missing, BLOCK)).toBe(false);
    expect(readFileSync(existing, "utf8")).toContain("# Keep");
    expect(readFileSync(existing, "utf8")).toContain("Use the memory MCP tools.");
    expect(existsSync(missing)).toBe(false);

    rmSync(dir, { recursive: true, force: true });
  });
});

describe("agentPointerBlock", () => {
  it("loads the system_prompts AGENTS.md template once, with MCP underscores", () => {
    const block = agentPointerBlock();
    expect(block.startsWith("<!-- context-eng:start -->\n")).toBe(true);
    expect(block.endsWith("<!-- context-eng:end -->\n")).toBe(true);
    expect(block).toContain("memory_search");
    expect(block).not.toContain("memory.search");
    expect(block.split("<!-- context-eng:start -->")).toHaveLength(2);
  });
});

const tempDir = (name: string) => mkdtempSync(path.join(os.tmpdir(), `context-eng-${name}-`));
const markers = (text: string) => text.split("<!-- context-eng:start -->").length - 1;

describe("pointer file locations", () => {
  it("writes each host's global file where that host reads it", () => {
    const home = tempDir("home");
    expect(writeGlobalPointer("codex", BLOCK, { home, env: {} })).toBe(path.join(home, ".codex", "AGENTS.md"));
    expect(writeGlobalPointer("claude", BLOCK, { home, env: {} })).toBe(path.join(home, ".claude", "CLAUDE.md"));
    expect(writeGlobalPointer("cursor", BLOCK, { home, env: {} })).toBe(path.join(home, ".cursor", "rules", "context-eng-memory.mdc"));
    rmSync(home, { recursive: true, force: true });
  });

  it("writes project rules for Cursor and Claude Code only", () => {
    const home = tempDir("home");
    const project = tempDir("project");
    const resolved = resolveProjectPath(project);
    expect(writePointers(["cursor", "claude"], BLOCK, { scope: "project", project, home })).toEqual([
      path.join(resolved, ".cursor", "rules", "context-eng-memory.mdc"),
      path.join(resolved, ".claude", "rules", "context-eng-memory.md"),
    ]);
    expect(writePointers(["codex"], BLOCK, { scope: "project", project, home })).toEqual([path.join(home, ".codex", "AGENTS.md")]);
    rmSync(home, { recursive: true, force: true });
    rmSync(project, { recursive: true, force: true });
  });

  it("writes global, project, or both rule files", () => {
    const home = tempDir("home");
    const project = tempDir("project");
    const resolved = resolveProjectPath(project);
    const globalRule = path.join(home, ".cursor", "rules", "context-eng-memory.mdc");
    const projectRule = path.join(resolved, ".cursor", "rules", "context-eng-memory.mdc");
    expect(writePointers(["cursor"], BLOCK, { scope: "global", project: undefined, home })).toEqual([globalRule]);
    expect(writePointers(["cursor"], BLOCK, { scope: "both", project, home })).toEqual([globalRule, projectRule]);
    expect(() => writePointers(["claude"], BLOCK, { scope: "both", project: undefined, home })).toThrow("requires --project <path>");
    rmSync(home, { recursive: true, force: true });
    rmSync(project, { recursive: true, force: true });
  });

  it("defaults the rule scope to global without --project and to project with it", () => {
    expect(parseCommand(["init", "--cursor-only"])).toMatchObject({ scope: "global" });
    expect(parseCommand(["init", "--cursor-only", "--project", "/repo"])).toMatchObject({ scope: "project" });
    expect(parseCommand(["init", "--claude-only", "--scope", "both", "--project", "/repo"])).toMatchObject({ scope: "both" });
    expect(parseCommand(["init", "--claude-only", "--scope", "global", "--project", "/repo"])).toMatchObject({ scope: "global" });
    // Refused at parse time, so the global file is never written before the error.
    expect(() => parseCommand(["init", "--cursor-only", "--scope", "both"])).toThrow("scope project or both requires --project <path>");
    // Codex keeps only a global file, so it needs no project.
    expect(parseCommand(["init", "--codex-only", "--scope", "both"])).toMatchObject({ scope: "both" });
  });
});

describe("OpenCode global instructions", () => {
  function home(): { home: string; agents: string; claude: string; done: () => void } {
    const dir = tempDir("home");
    return {
      home: dir,
      agents: path.join(dir, ".config", "opencode", "AGENTS.md"),
      claude: path.join(dir, ".claude", "CLAUDE.md"),
      done: () => rmSync(dir, { recursive: true, force: true }),
    };
  }
  const write = (h: { home: string }, env: NodeJS.ProcessEnv = {}) => writeGlobalPointer("opencode", agentPointerBlock(), { home: h.home, env });

  it("points at AGENTS.md in the OpenCode config dir", () => {
    expect(opencodeRulesFile("/tmp/home", {}).agentsFile).toBe(path.join("/tmp/home", ".config", "opencode", "AGENTS.md"));
    expect(opencodeRulesFile("/tmp/home", { XDG_CONFIG_HOME: "/xdg" }).agentsFile).toBe(path.join("/xdg", "opencode", "AGENTS.md"));
  });

  it("upserts into an existing OpenCode AGENTS.md and keeps its content", () => {
    const h = home();
    mkdirSync(path.dirname(h.agents), { recursive: true });
    writeFileSync(h.agents, "# Mine\n", "utf8");
    mkdirSync(path.dirname(h.claude), { recursive: true });
    writeFileSync(h.claude, "# Claude\n", "utf8");
    expect(write(h)).toBe(h.agents);
    const text = readFileSync(h.agents, "utf8");
    expect(text).toContain("# Mine");
    expect(markers(text)).toBe(1);
    expect(readFileSync(h.claude, "utf8")).toBe("# Claude\n");
    h.done();
  });

  it("writes into ~/.claude/CLAUDE.md instead of hiding it when OpenCode falls back to it", () => {
    const h = home();
    mkdirSync(path.dirname(h.claude), { recursive: true });
    writeFileSync(h.claude, "# Claude\n", "utf8");
    expect(write(h)).toBe(`${h.claude} (OpenCode reads it while ${h.agents} is absent; Claude Code reads it too. ` +
      "If you create that AGENTS.md later, rerun context-eng init --opencode-only)");
    expect(existsSync(h.agents)).toBe(false);
    expect(markers(readFileSync(h.claude, "utf8"))).toBe(1);
    write(h);
    expect(markers(readFileSync(h.claude, "utf8"))).toBe(1);
    h.done();
  });

  it("creates AGENTS.md when the CLAUDE.md fallback is disabled or missing", () => {
    for (const env of [{ OPENCODE_DISABLE_CLAUDE_CODE: "1" }, { OPENCODE_DISABLE_CLAUDE_CODE_PROMPT: "true" }]) {
      const h = home();
      mkdirSync(path.dirname(h.claude), { recursive: true });
      writeFileSync(h.claude, "# Claude\n", "utf8");
      expect(write(h, env)).toBe(h.agents);
      expect(readFileSync(h.claude, "utf8")).toBe("# Claude\n");
      h.done();
    }
    const h = home();
    expect(write(h)).toBe(h.agents);
    expect(markers(readFileSync(h.agents, "utf8"))).toBe(1);
    h.done();
  });
});

describe("global pointers keep the user's text", () => {
  it.each(["codex", "claude"] as const)("upserts only the marked block into %s's global file", (host) => {
    const home = tempDir("home");
    const file = writeGlobalPointer(host, BLOCK, { home, env: {} });
    writeFileSync(file, `# Mine\n\nKeep me.\n${BLOCK}\nTail.\n`, "utf8");

    expect(writeGlobalPointer(host, agentPointerBlock(), { home, env: {} })).toBe(file);
    const next = readFileSync(file, "utf8");
    expect(next).toContain("# Mine");
    expect(next).toContain("Keep me.");
    expect(next).toContain("Tail.");
    expect(next).toContain("memory_search");
    expect(markers(next)).toBe(1);
    rmSync(home, { recursive: true, force: true });
  });
});

describe("project rule files", () => {
  it("creates a Cursor rule with frontmatter and upserts the marked block on update", () => {
    const project = tempDir("project");
    const [file] = writePointers(["cursor"], BLOCK, { scope: "project", project, home: project });
    const created = readFileSync(file!, "utf8");
    expect(created).toContain("alwaysApply: true");
    expect(created).toContain("Use the memory MCP tools.");

    writePointers(["cursor"], agentPointerBlock(), { scope: "project", project, home: project });
    const next = readFileSync(file!, "utf8");
    expect(next).toContain("alwaysApply: true");
    expect(next).toContain("memory_search");
    expect(markers(next)).toBe(1);
    expect(next.startsWith("---\ndescription:")).toBe(true);
    rmSync(project, { recursive: true, force: true });
  });

  it("keeps a Cursor rule byte-identical when rewritten with the same block", () => {
    const project = tempDir("project");
    const [file] = writePointers(["cursor"], BLOCK, { scope: "project", project, home: project });
    const first = readFileSync(file!, "utf8");
    writePointers(["cursor"], BLOCK, { scope: "project", project, home: project });
    expect(readFileSync(file!, "utf8")).toBe(first);
    rmSync(project, { recursive: true, force: true });
  });

  it("keeps a CRLF Cursor rule's own frontmatter instead of adding a second block", () => {
    const project = tempDir("project");
    const file = path.join(project, ".cursor", "rules", "context-eng.mdc");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "---\r\ndescription: mine\r\nglobs: src/**\r\nalwaysApply: false\r\n---\r\nMy notes.\r\n");
    writePointers(["cursor"], BLOCK, { scope: "project", project, home: project });
    const text = readFileSync(file, "utf8");
    expect(text.match(/^---\r?$/gm)).toHaveLength(2);
    expect(text).toContain("globs: src/**");
    expect(text).toContain("My notes.");
    rmSync(project, { recursive: true, force: true });
  });

  it("upserts the Claude Code rule without Cursor frontmatter", () => {
    const project = tempDir("project");
    const [file] = writePointers(["claude"], BLOCK, { scope: "project", project, home: project });
    const created = readFileSync(file!, "utf8");
    expect(created).not.toContain("alwaysApply");
    expect(created).toContain("Use the memory MCP tools.");

    writePointers(["claude"], agentPointerBlock(), { scope: "project", project, home: project });
    const next = readFileSync(file!, "utf8");
    expect(next).toContain("memory_search");
    expect(markers(next)).toBe(1);
    rmSync(project, { recursive: true, force: true });
  });
});

describe.skipIf(process.platform === "win32")("init --recall across hosts", () => {
  it("sets up the other hosts and exits 1 when one host refuses", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "ce-init-hooks-"));
    const home = path.join(root, "home");
    const project = path.join(root, "project");
    mkdirSync(project, { recursive: true });
    const userSkill = path.join(home, ".claude", "skills", "recall", "SKILL.md");
    mkdirSync(path.dirname(userSkill), { recursive: true });
    writeFileSync(userSkill, "my own recall skill\n");
    const savedHome = process.env.HOME;
    const savedExitCode = process.exitCode;
    const lines: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((line: string) => { lines.push(line); });
    process.env.HOME = home;
    try {
      const command = parseCommand(["init", "--recall", "manual", "--claude-only", "--codex-only", "--project", project]);
      if (command.name !== "init-hooks") throw new Error(`parsed as ${command.name}`);
      await runInitHooks(command);
      expect(process.exitCode).toBe(1);
      expect(lines.join("\n")).toMatch(/claude recall: failed: A different recall skill owns/);
      expect(existsSync(path.join(home, ".agents", "skills", "recall", "SKILL.md"))).toBe(true);
      expect(readFileSync(userSkill, "utf8")).toBe("my own recall skill\n");
    } finally {
      log.mockRestore();
      process.env.HOME = savedHome;
      process.exitCode = savedExitCode;
      rmSync(root, { recursive: true, force: true });
    }
  });
});
