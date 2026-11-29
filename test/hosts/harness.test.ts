import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyHarnessChoiceKey, chosenHarnessIds, initialHarnessChoice } from "../../src/hosts/host-menu.js";
import {
  formatHostReport,
  installHosts,
  mcpLaunch,
  NPX_FALLBACK_WARNING,
  upsertCodexServer,
  upsertMcpJson,
  upsertOpencodeJson,
} from "../../src/hosts/harness.js";
import { detectHosts, HOST_IDS, opencodeConfigDir, opencodeConfigFile } from "../../src/hosts/specs.js";

const homes: string[] = [];

function tempHome(): string {
  const home = mkdtempSync(path.join(os.tmpdir(), "ce-harness-"));
  homes.push(home);
  return home;
}

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

const npx = (name: string) => name === "npx";

/** Detects hosts in `home` and installs into all of them, the way `init --yes` does. */
function install(home: string, options: Omit<Partial<Parameters<typeof installHosts>[0]>, "home" | "hits"> = {}) {
  const hasCommand = options.hasCommand ?? npx;
  return installHosts({ home, hits: detectHosts({ home, hasCommand, env: {} }), hasCommand, selected: HOST_IDS, env: {}, ...options });
}

describe("mcpLaunch", () => {
  it("uses npx when npx is available, pnpm dlx when only pnpm is", () => {
    expect(mcpLaunch((name) => name === "npx" || name === "pnpm", undefined, "linux")).toEqual({
      command: "npx", args: ["-y", "context-eng", "mcp"],
    });
    expect(mcpLaunch((name) => name === "pnpm", undefined, "linux")).toEqual({
      command: "pnpm", args: ["dlx", "context-eng", "mcp"],
    });
  });

  it("uses absolute node + entry paths when a durable runtime is given", () => {
    const durable = { nodePath: "/opt/node/bin/node", entryPath: "/opt/lib/context-eng/dist/cli-entry.js" };
    expect(mcpLaunch(npx, durable)).toEqual({ command: "/opt/node/bin/node", args: ["/opt/lib/context-eng/dist/cli-entry.js", "mcp"] });
  });
});

describe("detectHosts", () => {
  it("lists every host and marks only the ones present", () => {
    const home = tempHome();
    mkdirSync(path.join(home, ".cursor"));
    writeFileSync(path.join(home, ".claude.json"), "{}\n", "utf8");
    expect(detectHosts({ home, hasCommand: () => false, env: {} })).toEqual([
      { id: "cursor", installed: true, via: "~/.cursor" },
      { id: "claude", installed: true, via: "~/.claude.json" },
      { id: "codex", installed: false },
      { id: "opencode", installed: false },
    ]);
  });

  it("prefers a command on PATH over a config directory", () => {
    const home = tempHome();
    mkdirSync(path.join(home, ".codex"));
    expect(detectHosts({ home, hasCommand: (name) => name === "codex" })[2]).toEqual({ id: "codex", installed: true, via: "codex on PATH" });
  });

  it("detects OpenCode on PATH, by config dir, by ~/.opencode, and under XDG_CONFIG_HOME", () => {
    const home = tempHome();
    const find = (env: NodeJS.ProcessEnv, hasCommand: (name: string) => boolean = () => false) =>
      detectHosts({ home, hasCommand, env })[3];
    expect(find({})).toEqual({ id: "opencode", installed: false });
    expect(find({}, (name) => name === "opencode")).toMatchObject({ installed: true, via: "opencode on PATH" });
    mkdirSync(path.join(home, ".opencode"));
    expect(find({})).toMatchObject({ installed: true, via: "~/.opencode" });
    mkdirSync(path.join(home, ".config", "opencode"), { recursive: true });
    expect(find({})).toMatchObject({ installed: true, via: "~/.config/opencode" });
    const xdg = tempHome();
    mkdirSync(path.join(xdg, "opencode"));
    expect(opencodeConfigDir(home, { XDG_CONFIG_HOME: xdg })).toBe(path.join(xdg, "opencode"));
    expect(opencodeConfigDir(home, { XDG_CONFIG_HOME: "relative" })).toBe(path.join(home, ".config", "opencode"));
    expect(find({ XDG_CONFIG_HOME: xdg })).toMatchObject({ installed: true, via: path.join(xdg, "opencode") });
  });
});

describe("config merges", () => {
  it("keeps other Cursor servers and other Claude settings", () => {
    const server = { command: "npx", args: ["-y", "context-eng", "mcp"] };
    expect(upsertMcpJson(JSON.stringify({ mcpServers: { other: { command: "other" } } }), server)).toBe(
      `${JSON.stringify({ mcpServers: { other: { command: "other" }, "context-eng": server } }, null, 2)}\n`,
    );
    expect(JSON.parse(upsertMcpJson(JSON.stringify({ theme: "dark", mcpServers: {} }), server))).toMatchObject({ theme: "dark" });
  });

  it("replaces the Codex server table and keeps the next table", () => {
    const next = upsertCodexServer(
      "model = \"gpt\"\n\n[mcp_servers.context-eng]\ncommand = \"node\"\n\n[other]\nkeep = true\n",
      ['command = "npx"', 'args = ["-y", "context-eng", "mcp"]'],
    );
    expect(next).toBe('model = "gpt"\n\n[mcp_servers.context-eng]\ncommand = "npx"\nargs = ["-y", "context-eng", "mcp"]\n\n[other]\nkeep = true\n');
  });

  it("keeps env, timeouts and comments in the Codex server table, even after a multi-line args", () => {
    const next = upsertCodexServer(
      [
        "[mcp_servers.context-eng]",
        "# pinned home",
        'command = "old"',
        "args = [",
        '  "a]b", # bracket inside a string',
        "  'c',",
        "]",
        "startup_timeout_sec = 30",
        'env = { CONTEXT_ENG_HOME = "/custom" }',
        "",
        "[other]",
        "keep = true",
      ].join("\n"),
      ['command = "node"', 'args = ["cli-entry.js", "mcp"]'],
    );
    expect(next).toBe([
      "[mcp_servers.context-eng]",
      'command = "node"',
      'args = ["cli-entry.js", "mcp"]',
      "# pinned home",
      "startup_timeout_sec = 30",
      'env = { CONTEXT_ENG_HOME = "/custom" }',
      "",
      "[other]",
      "keep = true",
      "",
    ].join("\n"));
  });

  it("writes into mcp.servers when the OpenCode file already uses the V2 shape and drops a legacy duplicate", () => {
    const server = { type: "local", command: ["npx", "-y", "context-eng", "mcp"] };
    const next = JSON.parse(upsertOpencodeJson(JSON.stringify({
      plugins: ["./plugins/a.js"],
      mcp: { timeout: { startup: 1000 }, servers: { other: { type: "local", command: ["x"] } }, "context-eng": { type: "local", command: ["old"] } },
    }), server)) as Record<string, unknown>;
    expect(next).toEqual({
      plugins: ["./plugins/a.js"],
      mcp: { timeout: { startup: 1000 }, servers: { other: { type: "local", command: ["x"] }, "context-eng": server } },
    });
  });

  it("treats a legacy OpenCode server literally named servers as a server, not the V2 map", () => {
    const server = { type: "local", command: ["npx"] };
    const legacy = { servers: { type: "local", command: ["s"] } };
    const next = JSON.parse(upsertOpencodeJson(JSON.stringify({ mcp: legacy }), server)) as { mcp: Record<string, unknown> };
    expect(next.mcp).toEqual({ ...legacy, "context-eng": server });
  });
});

describe("harness choice", () => {
  it("starts with every host selected and drops the one toggled off", () => {
    let choice = initialHarnessChoice(["cursor", "claude", "codex"]);
    expect(chosenHarnessIds(choice)).toEqual(["cursor", "claude", "codex"]);
    for (const key of ["\u001b[B", " "]) {
      const step = applyHarnessChoiceKey(choice, key);
      if (step.state !== "editing") throw new Error(`unexpected ${step.state}`);
      choice = step.choice;
    }
    expect(applyHarnessChoiceKey(choice, "\n")).toEqual({ state: "done", choice });
    expect(applyHarnessChoiceKey(choice, "\u0003")).toEqual({ state: "aborted" });
    expect(chosenHarnessIds(choice)).toEqual(["cursor", "codex"]);
  });

  it("wraps the cursor at both ends", () => {
    const choice = initialHarnessChoice(["cursor", "claude", "codex"]);
    expect(applyHarnessChoiceKey(choice, "k")).toMatchObject({ choice: { cursor: 2 } });
    expect(applyHarnessChoiceKey({ ...choice, cursor: 2 }, "j")).toMatchObject({ choice: { cursor: 0 } });
  });
});

describe("installHosts", () => {
  it("writes only installed hosts and lists the rest", async () => {
    const home = tempHome();
    mkdirSync(path.join(home, ".cursor"));
    mkdirSync(path.join(home, ".codex"));
    const report = await install(home);
    expect(formatHostReport(report)).toBe([
      "Harnesses",
      `  cursor: installed (~/.cursor) -> ${path.join(home, ".cursor", "mcp.json")}`,
      "  claude: not installed",
      `  codex: installed (~/.codex) -> ${path.join(home, ".codex", "config.toml")}`,
      "  opencode: not installed",
      "  server: npx -y context-eng mcp",
      NPX_FALLBACK_WARNING,
    ].join("\n"));
    expect(JSON.parse(readFileSync(path.join(home, ".cursor", "mcp.json"), "utf8"))).toEqual({
      mcpServers: { "context-eng": { command: "npx", args: ["-y", "context-eng", "mcp"] } },
    });
    expect(readFileSync(path.join(home, ".codex", "config.toml"), "utf8")).toContain("[mcp_servers.context-eng]");
  });

  it("reports every status in the report text", () => {
    const launch = { command: "node", args: ["x"] };
    const via = "~/.x";
    expect(formatHostReport({ launch, hosts: [
      { id: "cursor", status: "not_selected", via },
      { id: "claude", status: "failed", via, error: "boom" },
      { id: "codex", status: "kept", via, file: "/c" },
      { id: "opencode", status: "unchanged", via, file: "/o" },
    ] })).toBe([
      "Harnesses",
      "  cursor: installed (~/.x) - not selected",
      "  claude: installed (~/.x) - boom",
      "  codex: installed (~/.x) - kept existing setup in /c",
      "  opencode: installed (~/.x) - already configured in /o",
      "  server: node x",
    ].join("\n"));
  });

  it("leaves an invalid Cursor config untouched", async () => {
    const home = tempHome();
    const file = path.join(home, ".cursor", "mcp.json");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "{", "utf8");
    const report = await install(home, { hasCommand: () => false });
    expect(report.hosts[0]).toMatchObject({ status: "failed", error: expect.stringContaining("invalid JSON") });
    expect(readFileSync(file, "utf8")).toBe("{");
  });

  it("uses pnpm dlx in the written server when npx is absent", async () => {
    const home = tempHome();
    mkdirSync(path.join(home, ".claude"));
    const report = await install(home, { hasCommand: (name) => name === "pnpm" });
    expect(JSON.parse(readFileSync(path.join(home, ".claude.json"), "utf8")).mcpServers["context-eng"]).toEqual({
      type: "stdio", command: "pnpm", args: ["dlx", "context-eng", "mcp"],
    });
    expect(report.launch.command).toBe("pnpm");
  });

  it("does not write a host the user turned off", async () => {
    const home = tempHome();
    mkdirSync(path.join(home, ".cursor"));
    mkdirSync(path.join(home, ".codex"));
    const report = await install(home, { hasCommand: () => false, selected: ["cursor"] });
    expect(formatHostReport(report)).toContain("codex: installed (~/.codex) - not selected");
    expect(readFileSync(path.join(home, ".cursor", "mcp.json"), "utf8")).toContain("context-eng");
    expect(() => readFileSync(path.join(home, ".codex", "config.toml"), "utf8")).toThrow();
  });

  it("keeps an identical Claude server without rewriting the config", async () => {
    const home = tempHome();
    const file = path.join(home, ".claude.json");
    const original = JSON.stringify({
      theme: "dark",
      mcpServers: { "context-eng": { type: "stdio", command: "npx", args: ["-y", "context-eng", "mcp"] } },
    });
    writeFileSync(file, original, "utf8");
    expect((await install(home)).hosts[1]).toMatchObject({ status: "unchanged", file });
    expect(readFileSync(file, "utf8")).toBe(original);
  });

  it("replaces an old npx Claude server with the absolute launch only after confirmation", async () => {
    const home = tempHome();
    const file = path.join(home, ".claude.json");
    const original = JSON.stringify({ mcpServers: {
      "context-eng": { type: "stdio", command: "npx", args: ["-y", "context-eng", "mcp"] },
    } });
    writeFileSync(file, original, "utf8");
    const durable = { nodePath: "/opt/node/bin/node", entryPath: "/opt/lib/context-eng/dist/cli-entry.js" };

    expect((await install(home, { durable })).hosts[1]).toMatchObject({ status: "kept", file });
    expect(readFileSync(file, "utf8")).toBe(original);

    const asked: string[] = [];
    const replaced = await install(home, { durable, confirmReplace: (id, target) => { asked.push(`${id} ${target}`); return true; } });
    expect(asked).toEqual([`claude ${file}`]);
    expect(replaced.hosts[1]).toMatchObject({ status: "written", file });
    expect(JSON.parse(readFileSync(file, "utf8")).mcpServers["context-eng"]).toEqual({
      type: "stdio", command: "/opt/node/bin/node", args: ["/opt/lib/context-eng/dist/cli-entry.js", "mcp"],
    });
    expect(formatHostReport(replaced)).not.toContain("warning:");
  });

  it("keeps a different Codex server and its tool approvals until replacement is accepted", async () => {
    const home = tempHome();
    const file = path.join(home, ".codex", "config.toml");
    const original = '[mcp_servers.context-eng]\ncommand = "node"\nargs = ["custom.js"]\n\n[mcp_servers.context-eng.tools.memory_search]\napproval_mode = "approve"\n';
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, original, "utf8");

    expect((await install(home)).hosts[2]).toMatchObject({ status: "kept", file });
    expect(readFileSync(file, "utf8")).toBe(original);

    await install(home, { confirmReplace: (id) => id === "codex" });
    const updated = readFileSync(file, "utf8");
    expect(updated).toContain('command = "npx"');
    expect(updated).toContain('[mcp_servers.context-eng.tools.memory_search]\napproval_mode = "approve"');
    expect((await install(home)).hosts[2]).toMatchObject({ status: "unchanged", file });
    expect(readFileSync(file, "utf8")).toBe(updated);
  });

  it("recognizes a quoted Codex server name before writing", async () => {
    const home = tempHome();
    const file = path.join(home, ".codex", "config.toml");
    const original = '[mcp_servers."context-eng"]\ncommand = "node"\nargs = ["custom.js"]\n';
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, original, "utf8");
    expect((await install(home)).hosts[2]).toMatchObject({ status: "kept", file });
    expect(readFileSync(file, "utf8")).toBe(original);
  });

  it("treats a Codex server written in another TOML spelling as unchanged", async () => {
    const home = tempHome();
    const file = path.join(home, ".codex", "config.toml");
    mkdirSync(path.dirname(file), { recursive: true });
    await install(home);
    const ours = readFileSync(file, "utf8");
    const args = /args = \[(.*)\]/.exec(ours)![1]!.split(", ").map((arg) => `  ${arg},`);
    const respelled = ours.replace(/args = \[.*\]/, ["args = [", ...args, "]"].join("\n"));
    writeFileSync(file, respelled, "utf8");
    expect((await install(home)).hosts[2]).toMatchObject({ status: "unchanged", file });
    expect(readFileSync(file, "utf8")).toBe(respelled);
  });

  it("keeps the Codex server's env and timeout when replacing its launch", async () => {
    const home = tempHome();
    const file = path.join(home, ".codex", "config.toml");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '[mcp_servers.context-eng]\ncommand = "node"\nargs = ["old.js"]\nstartup_timeout_sec = 30\nenv = { CONTEXT_ENG_HOME = "/custom" }\n', "utf8");
    expect((await install(home, { confirmReplace: () => true })).hosts[2]).toMatchObject({ status: "written", file });
    const updated = readFileSync(file, "utf8");
    expect(updated).toContain('command = "npx"');
    expect(updated).toContain("startup_timeout_sec = 30");
    expect(updated).toContain('env = { CONTEXT_ENG_HOME = "/custom" }');
    expect((await install(home)).hosts[2]).toMatchObject({ status: "unchanged", file });
  });

  it("refuses to write a Codex config it cannot rewrite in place", async () => {
    const home = tempHome();
    const file = path.join(home, ".codex", "config.toml");
    mkdirSync(path.dirname(file), { recursive: true });
    for (const original of [
      '[mcp_servers]\n"context-eng" = { command = "node", args = ["custom.js"] }\n',
      '[mcp_servers.context-eng]\ncommand = "unterminated\n',
    ]) {
      writeFileSync(file, original, "utf8");
      expect((await install(home, { confirmReplace: () => true })).hosts[2]).toMatchObject({ status: "failed" });
      expect(readFileSync(file, "utf8")).toBe(original);
    }
  });
});

describe("OpenCode", () => {
  const server = { type: "local", command: ["npx", "-y", "context-eng", "mcp"] };

  function opencodeFile(home: string, name = "opencode.json"): string {
    return path.join(home, ".config", "opencode", name);
  }

  it("creates opencode.json with $schema and the legacy entry both V1 and V2 accept", async () => {
    const home = tempHome();
    mkdirSync(path.join(home, ".opencode"));
    expect((await install(home)).hosts[3]).toMatchObject({ id: "opencode", status: "written", file: opencodeFile(home) });
    expect(JSON.parse(readFileSync(opencodeFile(home), "utf8"))).toEqual({
      $schema: "https://opencode.ai/config.json",
      mcp: { "context-eng": server },
    });
  });

  it("keeps other legacy servers and settings", () => {
    const next = JSON.parse(upsertOpencodeJson(JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      plugin: ["./p.js"],
      mcp: { blender: { type: "local", command: ["uv"], enabled: true } },
    }), server)) as Record<string, unknown>;
    expect(next).toEqual({
      $schema: "https://opencode.ai/config.json",
      plugin: ["./p.js"],
      mcp: { blender: { type: "local", command: ["uv"], enabled: true }, "context-eng": server },
    });
  });

  it("leaves an identical entry alone and preserves a different one until replacement is accepted", async () => {
    const home = tempHome();
    const file = opencodeFile(home);
    mkdirSync(path.dirname(file), { recursive: true });
    const same = JSON.stringify({ mcp: { servers: { "context-eng": server } } });
    writeFileSync(file, same, "utf8");
    chmodSync(file, 0o600);
    expect((await install(home)).hosts[3]).toMatchObject({ status: "unchanged", file });
    expect(readFileSync(file, "utf8")).toBe(same);

    const different = JSON.stringify({ mcp: { "context-eng": { type: "local", command: ["node", "custom.js"] } } });
    writeFileSync(file, different, "utf8");
    expect((await install(home)).hosts[3]).toMatchObject({ status: "kept", file });
    expect(readFileSync(file, "utf8")).toBe(different);

    await install(home, { confirmReplace: (id) => id === "opencode" });
    expect(JSON.parse(readFileSync(file, "utf8")).mcp["context-eng"]).toEqual(server);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("replaces a remote entry with the local launch when accepted", async () => {
    const home = tempHome();
    const file = opencodeFile(home);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ mcp: { "context-eng": { type: "remote", url: "http://x/mcp" } } }), "utf8");
    await install(home, { confirmReplace: () => true });
    expect(JSON.parse(readFileSync(file, "utf8")).mcp["context-eng"]).toEqual(server);
  });

  it("prefers opencode.json when both files exist and reports invalid JSON untouched", async () => {
    const home = tempHome();
    mkdirSync(path.join(home, ".config", "opencode"), { recursive: true });
    writeFileSync(opencodeFile(home, "opencode.jsonc"), "{}", "utf8");
    writeFileSync(opencodeFile(home), "{", "utf8");
    expect(opencodeConfigFile(home, {})).toBe(opencodeFile(home));
    expect((await install(home)).hosts[3]).toMatchObject({ status: "failed", error: expect.stringContaining("invalid JSON") });
    expect(readFileSync(opencodeFile(home), "utf8")).toBe("{");
  });

  it("writes the durable node + entry launch as one command array", async () => {
    const home = tempHome();
    mkdirSync(path.join(home, ".opencode"));
    const durable = { nodePath: "/opt/node/bin/node", entryPath: "/opt/lib/context-eng/dist/cli-entry.js" };
    await install(home, { durable });
    expect(JSON.parse(readFileSync(opencodeFile(home), "utf8")).mcp["context-eng"]).toEqual({
      type: "local", command: ["/opt/node/bin/node", "/opt/lib/context-eng/dist/cli-entry.js", "mcp"],
    });
  });
});
