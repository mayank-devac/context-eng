import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkLaunch, formatDoctor, isOlderVersion, runDoctor, shellWords } from "../../src/hosts/doctor.js";
import { packageVersion } from "../../src/lib/package-root.js";
import { checkSpawnDepth, DEPTH_VARIABLE, MAX_DEPTH } from "../../src/cli/spawn-guard.js";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ce-doctor-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("checkSpawnDepth", () => {
  it("allows a normal start and passes depth + 1 to children", () => {
    expect(checkSpawnDepth({})).toEqual({ ok: true, nextDepth: "1" });
    expect(checkSpawnDepth({ [DEPTH_VARIABLE]: "1" })).toEqual({ ok: true, nextDepth: "2" });
  });

  it("refuses once the nesting limit is reached", () => {
    const result = checkSpawnDepth({ [DEPTH_VARIABLE]: String(MAX_DEPTH) });
    expect(result.ok).toBe(false);
  });

  it("treats junk values as depth 0", () => {
    expect(checkSpawnDepth({ [DEPTH_VARIABLE]: "abc" })).toEqual({ ok: true, nextDepth: "1" });
    expect(checkSpawnDepth({ [DEPTH_VARIABLE]: "-5" })).toEqual({ ok: true, nextDepth: "1" });
  });
});

describe("doctor", () => {
  const exists = (file: string) => file.startsWith("/good/");

  it("flags npx, missing paths, and accepts good absolute paths", () => {
    expect(checkLaunch("f", "MCP server", ["npx", "-y", "context-eng", "mcp"], exists).level).toBe("warn");
    expect(checkLaunch("f", "MCP server", ["pnpm", "dlx", "context-eng", "mcp"], exists).level).toBe("warn");
    expect(checkLaunch("f", "MCP server", ["/gone/node", "/good/cli-entry.js", "mcp"], exists)).toMatchObject({
      level: "error", message: expect.stringContaining("/gone/node"),
    });
    expect(checkLaunch("f", "MCP server", ["/good/node", "/good/cli-entry.js", "mcp"], exists).level).toBe("ok");
  });

  it("does not mistake a package named like npx for the launcher", () => {
    expect(checkLaunch("f", "MCP server", ["/good/node", "/good/npx-helper.js"], exists).level).toBe("ok");
  });

  it("splits quoted hook commands", () => {
    expect(shellWords("'/a b/node' '/x/cli-entry.js' 'hook' --context-eng-recall")).toEqual([
      "/a b/node", "/x/cli-entry.js", "hook", "--context-eng-recall",
    ]);
  });

  it("reads Claude, Cursor, Codex servers and hooks from a home folder", () => {
    const home = tempDir();
    const project = tempDir();
    writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ mcpServers: {
      "context-eng": { type: "stdio", command: "/good/node", args: ["/good/cli-entry.js", "mcp"] },
    } }));
    mkdirSync(path.join(home, ".cursor"));
    writeFileSync(path.join(home, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: {
      other: { command: "npx" },
      "context-eng": { command: "npx", args: ["-y", "context-eng", "mcp"] },
    } }));
    mkdirSync(path.join(home, ".codex"));
    writeFileSync(path.join(home, ".codex", "config.toml"), [
      "[mcp_servers.context-eng]",
      'command = "/gone/node"',
      'args = ["/good/cli-entry.js", "mcp"]',
      "[mcp_servers.other]",
      'command = "npx"',
    ].join("\n"));
    mkdirSync(path.join(home, ".claude"));
    writeFileSync(path.join(home, ".claude", "settings.json"), JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [
      { type: "command", command: "'/good/node' '/good/cli-entry.js' 'hook' --context-eng-recall" },
      { type: "command", command: "echo unrelated" },
    ] }] } }));
    mkdirSync(path.join(project, ".codex"));
    writeFileSync(path.join(project, ".codex", "hooks.json"), "{");

    const findings = runDoctor({ home, projectPath: project, exists });
    expect(findings.map((item) => [item.file.replace(home, "~").replace(project, "<project>"), item.what, item.level, item.message]))
      .toEqual([
        ["~/.claude.json", "MCP server", "ok", "/good/node /good/cli-entry.js mcp"],
        ["~/.cursor/mcp.json", "MCP server", "warn", expect.stringContaining("npx")],
        ["~/.codex/config.toml", "MCP server", "error", expect.stringContaining("missing /gone/node")],
        ["~/.claude/settings.json", "hook", "ok", expect.any(String)],
        ["<project>/.codex/hooks.json", "hooks", "error", "config is not valid JSON"],
      ]);
    expect(formatDoctor(findings)).toContain("3 problem(s) found.");
  });

  it("reads every TOML spelling of the Codex server: multi-line args, literal strings, \\U escapes", () => {
    const home = tempDir();
    mkdirSync(path.join(home, ".codex"));
    writeFileSync(path.join(home, ".codex", "config.toml"), [
      "[mcp_servers.context-eng]",
      String.raw`command = "/opt/\U0001F600/node"`,
      "args = [",
      "  '/opt/lib/cli-entry.js', # the installed entry",
      '  "mcp",',
      "]",
    ].join("\n"));
    const findings = runDoctor({ home, projectPath: tempDir(), exists: () => true });
    expect(findings.filter((item) => item.file.endsWith("config.toml")).map((item) => [item.level, item.message]))
      .toEqual([["ok", "/opt/\u{1F600}/node /opt/lib/cli-entry.js mcp"]]);
  });

  it("asks for a hand check when config.toml is not valid TOML, instead of calling it invalid JSON", () => {
    const home = tempDir();
    mkdirSync(path.join(home, ".codex"));
    writeFileSync(path.join(home, ".codex", "config.toml"), ["[mcp_servers.context-eng]", 'command = "unterminated'].join("\n"));
    const findings = runDoctor({ home, projectPath: tempDir(), exists: () => true });
    expect(findings.filter((item) => item.file.endsWith("config.toml")).map((item) => [item.level, item.message]))
      .toEqual([["warn", "could not read it (invalid TOML at line 2); check it by hand"]]);
  });

  it("reads OpenCode servers in both config shapes, with or without JSONC comments", () => {
    const home = tempDir();
    const project = tempDir();
    const dir = path.join(home, ".config", "opencode");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "opencode.json"), JSON.stringify({ mcp: { servers: {
      "context-eng": { type: "local", command: ["/good/node", "/good/cli-entry.js", "mcp"] },
    } } }));
    writeFileSync(path.join(dir, "opencode.jsonc"), '{\n  // comment\n  "mcp": { "context-eng": {} }\n}\n');
    writeFileSync(path.join(project, "opencode.json"), JSON.stringify({ mcp: {
      "context-eng": { type: "local", command: ["npx", "-y", "context-eng", "mcp"], enabled: true },
    } }));
    mkdirSync(path.join(project, ".opencode"));
    writeFileSync(path.join(project, ".opencode", "opencode.jsonc"), "{\n  // no server here\n}\n");

    const findings = runDoctor({ home, projectPath: project, exists });
    expect(findings.map((item) => [item.file.replace(home, "~").replace(project, "<project>"), item.level])).toEqual([
      ["~/.config/opencode/opencode.json", "ok"],
      ["~/.config/opencode/opencode.jsonc", "error"],
      ["<project>/opencode.json", "warn"],
      ["~/.config/opencode/AGENTS.md", "warn"],
    ]);
  });

  it("ignores configs without context-eng", () => {
    const home = tempDir();
    const project = tempDir();
    const dir = path.join(home, ".config", "opencode");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "opencode.json"), '{\n  // theme only\n  "theme": "x",\n}\n');
    writeFileSync(path.join(project, "opencode.json"), "{");
    expect(runDoctor({ home, projectPath: project, exists })).toEqual([]);

    writeFileSync(path.join(project, "opencode.json"), '{ "mcp": { "context-eng": ');
    expect(runDoctor({ home, projectPath: project, exists }).map((item) => item.level)).toEqual(["error"]);
  });

  describe("which version an app starts", () => {
    /** A Claude config that starts the context-eng installed at `root`, whose manifest is `manifest`. */
    function check(manifest: string, entry = "dist/cli-entry.js") {
      const home = tempDir();
      const root = path.join(home, "node_modules", "context-eng");
      const file = path.join(root, entry);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, "");
      writeFileSync(path.join(root, "package.json"), manifest);
      writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ mcpServers: {
        "context-eng": { command: process.execPath, args: [file, "mcp"] },
      } }));
      return { root, findings: runDoctor({ home, projectPath: tempDir() }) };
    }
    const version = (value: string) => JSON.stringify({ name: "context-eng", version: value });

    it("warns when an app starts an older version than the one running doctor", () => {
      expect(check(version("0.0.9")).findings).toMatchObject([
        { level: "warn", message: expect.stringMatching(new RegExp(`starts 0\\.0\\.9.*you are running ${packageVersion()}.*context-eng init`)) },
      ]);
    });

    it.each([["the same", packageVersion()], ["a newer", "999.10.0"]])("accepts %s version", (_, value) => {
      expect(check(version(value)).findings).toMatchObject([{ level: "ok" }]);
    });

    it("warns when an app runs a source folder instead of an installed release", () => {
      const { root, findings } = check(version(packageVersion()), "src/cli-entry.ts");
      expect(findings).toMatchObject([{ level: "warn", message: expect.stringContaining(`source folder ${root}`) }]);
    });

    it("warns instead of failing when the installed package.json is broken", () => {
      expect(check("{").findings).toMatchObject([{ level: "warn", message: expect.stringContaining("package.json") }]);
    });

    it("compares version numbers, not text", () => {
      expect(isOlderVersion("0.9.0", "0.10.0")).toBe(true);
      expect(isOlderVersion("0.10.0", "0.9.0")).toBe(false);
      expect(isOlderVersion("1.0.0", "0.99.99")).toBe(false);
      expect(isOlderVersion("0.4.0", "0.4.0")).toBe(false);
    });
  });

  it("says so when nothing is configured", () => {
    expect(formatDoctor(runDoctor({ home: tempDir(), projectPath: tempDir() }))).toContain("no context-eng launches found");
  });
});
