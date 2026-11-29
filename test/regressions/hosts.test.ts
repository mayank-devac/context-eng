// One test per host-integration bug fixed in git history; each title starts with the fixing commit.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { RECALL_OWNER_FLAG } from "../../src/constants/strings.js";
import { checkLaunch, runDoctor } from "../../src/hosts/doctor.js";
import { formatHostReport, installHosts, mcpLaunch, NPX_FALLBACK_WARNING } from "../../src/hosts/harness.js";
import { hasCommandHook, installRecallHooks, mergeCommandHookConfig } from "../../src/hosts/hook-install.js";
import { fillTemplate } from "../../src/hosts/postsession.js";
import { detectHosts, HOST_IDS } from "../../src/hosts/specs.js";

const dirs: string[] = [];
function tempDir(): string {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "ce-regressions-")));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const npx = (name: string) => name === "npx";
const good = (file: string) => file.startsWith("/good/");

function install(home: string, options: Omit<Partial<Parameters<typeof installHosts>[0]>, "home" | "hits"> = {}) {
  const hasCommand = options.hasCommand ?? npx;
  return installHosts({ home, hits: detectHosts({ home, hasCommand, env: {} }), hasCommand, selected: HOST_IDS, env: {}, ...options });
}

function write(file: string, text: string): string {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text, "utf8");
  return file;
}

const opencodeJson = (home: string, name = "opencode.json") => path.join(home, ".config", "opencode", name);
const local = { type: "local", command: ["npx", "-y", "context-eng", "mcp"] };

describe("Windows launches", () => {
  const winExists = (file: string) => file.toLowerCase().startsWith("c:\\good\\");
  const check = (words: string[]) => checkLaunch("f", "MCP server", words, winExists, path.win32);

  it("5845290: init wraps npx and pnpm dlx in cmd /c, but starts a durable node.exe directly", () => {
    expect(mcpLaunch(npx, undefined, "win32")).toEqual({ command: "cmd", args: ["/c", "npx", "-y", "context-eng", "mcp"] });
    expect(mcpLaunch((name) => name === "pnpm", undefined, "win32")).toEqual({ command: "cmd", args: ["/c", "pnpm", "dlx", "context-eng", "mcp"] });
    const durable = { nodePath: "C:\\Program Files\\nodejs\\node.exe", entryPath: "C:\\npm\\context-eng\\dist\\cli-entry.js" };
    expect(mcpLaunch(npx, durable, "win32")).toEqual({ command: durable.nodePath, args: [durable.entryPath, "mcp"] });
  });

  it("5845290: init writes the cmd /c wrapper to Claude and Codex configs and still warns", async () => {
    const home = tempDir();
    mkdirSync(path.join(home, ".claude"));
    mkdirSync(path.join(home, ".codex"));
    const report = await install(home, { platform: "win32" });
    expect(JSON.parse(readFileSync(path.join(home, ".claude.json"), "utf8")).mcpServers["context-eng"]).toEqual({
      type: "stdio", command: "cmd", args: ["/c", "npx", "-y", "context-eng", "mcp"],
    });
    expect(readFileSync(path.join(home, ".codex", "config.toml"), "utf8")).toContain('args = ["/c", "npx", "-y", "context-eng", "mcp"]');
    expect(formatHostReport(report)).toContain(NPX_FALLBACK_WARNING);
  });

  it("5845290: doctor unwraps cmd /c npx instead of reporting /c as a missing path", () => {
    expect(path.win32.isAbsolute("/c")).toBe(true);
    expect(check(["cmd", "/c", "npx", "-y", "context-eng", "mcp"]).level).toBe("warn");
    expect(check(["C:\\Windows\\System32\\cmd.exe", "/d", "/s", "/c", "npx", "context-eng", "mcp"]).level).toBe("warn");
  });

  it("5845290: doctor flags .cmd and .exe package runners given by full path or in capitals", () => {
    expect(check(["C:\\Program Files\\nodejs\\npx.cmd", "-y", "context-eng", "mcp"]).level).toBe("warn");
    expect(check(["PNPM.CMD", "dlx", "context-eng", "mcp"]).level).toBe("warn");
    expect(check(["npx.exe", "context-eng", "mcp"]).level).toBe("warn");
  });

  it("5845290: doctor checks drive-letter paths, including inside cmd /c", () => {
    expect(check(["C:\\good\\node.exe", "C:\\good\\cli-entry.js", "mcp"]).level).toBe("ok");
    expect(check(["cmd", "/c", "C:\\good\\node.exe", "C:\\good\\cli-entry.js", "mcp"]).level).toBe("ok");
    expect(check(["C:\\gone\\node.exe", "C:\\good\\cli-entry.js", "mcp"])).toMatchObject({
      level: "error", message: expect.stringContaining("C:\\gone\\node.exe"),
    });
  });
});

describe("OpenCode", () => {
  it("199e4d2: an entry with extra user settings and the same launch is unchanged; a replace keeps those settings", async () => {
    const home = tempDir();
    const file = opencodeJson(home);
    const extras = { disabled: false, timeout: { catalog: 30000 }, environment: { KEY: "v" } };
    const tuned = write(file, JSON.stringify({ mcp: { servers: { "context-eng": { ...local, ...extras } } } }));
    const before = readFileSync(tuned, "utf8");
    expect((await install(home)).hosts[3]).toMatchObject({ status: "unchanged", file });
    expect(readFileSync(file, "utf8")).toBe(before);

    write(file, JSON.stringify({ mcp: { servers: { "context-eng": { type: "local", command: ["node", "old.js"], ...extras } } } }));
    await install(home, { confirmReplace: () => true });
    expect(JSON.parse(readFileSync(file, "utf8")).mcp.servers["context-eng"]).toEqual({ ...local, ...extras });
  });

  it("07e1901: doctor accepts a remote context-eng server", () => {
    const project = tempDir();
    write(path.join(project, "opencode.json"), JSON.stringify({ mcp: { "context-eng": { type: "remote", url: "http://localhost:4000/mcp" } } }));
    expect(runDoctor({ home: tempDir(), projectPath: project, exists: good })).toEqual([{
      level: "ok", file: path.join(project, "opencode.json"), what: "MCP server", message: "remote server; no local launch to check",
    }]);
  });

  it("696b055: init reads comments in opencode.json: unchanged when current, a hand-edit error otherwise", async () => {
    const home = tempDir();
    const file = write(opencodeJson(home), `{\n  // mine\n  "mcp": { "context-eng": ${JSON.stringify(local)}, },\n}\n`);
    expect((await install(home)).hosts[3]).toMatchObject({ status: "unchanged", file });

    const missing = '{\n  // mine\n  "mcp": {}\n}\n';
    write(file, missing);
    expect((await install(home)).hosts[3]).toMatchObject({
      status: "failed", error: expect.stringMatching(/add the server by hand.*"context-eng"/),
    });
    expect(readFileSync(file, "utf8")).toBe(missing);
  });

  it("696b055: init uses an existing opencode.jsonc but never rewrites one with comments", async () => {
    const home = tempDir();
    const file = write(opencodeJson(home, "opencode.jsonc"), '{ "$schema": "https://opencode.ai/config.json" }');
    expect((await install(home)).hosts[3]).toMatchObject({ status: "written", file });
    expect(JSON.parse(readFileSync(file, "utf8")).mcp["context-eng"]).toEqual(local);

    const commented = '{\n  // my servers\n  "mcp": {}\n}\n';
    write(file, commented);
    expect((await install(home)).hosts[3]).toMatchObject({ status: "failed", error: expect.stringContaining("add the server by hand") });
    expect(readFileSync(file, "utf8")).toBe(commented);
  });

  it("0728ab2: doctor and init agree on the OpenCode server for any config", async () => {
    const home = tempDir();
    const project = tempDir();
    const file = opencodeJson(home);
    const launch = ["/good/node", "/good/cli-entry.js", "mcp"];
    const key = fc.stringMatching(/^[a-z][a-z0-9-]{0,7}$/).filter((name) => name !== "context-eng" && name !== "servers");
    const entry = fc.oneof(
      fc.constant({ type: "local", command: launch }),
      fc.record({ type: fc.constant("local"), command: fc.array(fc.string(), { maxLength: 3 }), enabled: fc.boolean() }),
      fc.constant({ type: "remote", url: "http://localhost:4000/mcp" }),
      fc.jsonValue({ maxDepth: 2 }),
    );
    const others = fc.dictionary(key, entry, { maxKeys: 3 });
    const servers = fc.oneof(
      fc.constant(undefined),
      fc.record({ map: others, ours: fc.option(entry, { nil: undefined }) })
        .map(({ map, ours }) => (ours === undefined ? map : { ...map, "context-eng": ours })),
      fc.constant({ type: "local", command: ["a legacy server named servers"] }),
    );
    const config = fc.record({ others, servers, legacy: fc.option(entry, { nil: undefined }) }).map(({ others, servers, legacy }) => ({
      theme: "x",
      mcp: { ...others, ...(servers === undefined ? {} : { servers }), ...(legacy === undefined ? {} : { "context-eng": legacy }) },
    }));
    const durable = { nodePath: "/good/node", entryPath: "/good/cli-entry.js" };
    await fc.assert(fc.asyncProperty(config, async (value) => {
      write(file, JSON.stringify(value));
      const seen = runDoctor({ home, projectPath: project, exists: good }).filter((item) => item.file === file && item.what === "MCP server");
      const { hosts } = await installHosts({
        home, hits: [{ id: "opencode", installed: true, via: "test" }], selected: ["opencode"], hasCommand: npx, durable, env: {},
        confirmReplace: () => false,
      });
      const status = hosts[0]?.status;
      expect(seen.length > 0).toBe(status === "unchanged" || status === "kept");
      expect(seen.some((item) => item.level === "ok" && item.message === launch.join(" "))).toBe(status === "unchanged");
    }), { numRuns: 150 });
  });

  it("01462be: doctor warns when the rules file OpenCode loads lost the context-eng instructions", () => {
    const home = tempDir();
    write(opencodeJson(home), JSON.stringify({ mcp: { "context-eng": { type: "local", command: ["/good/node", "/good/cli-entry.js", "mcp"] } } }));
    const instructions = () => runDoctor({ home, projectPath: tempDir(), exists: good, env: {} })
      .filter((item) => item.what === "OpenCode instructions").map((item) => item.file);

    // OpenCode falls back to ~/.claude/CLAUDE.md while its AGENTS.md is absent.
    write(path.join(home, ".claude", "CLAUDE.md"), "# Claude\n<!-- context-eng:start -->\nx\n<!-- context-eng:end -->\n");
    expect(instructions()).toEqual([]);

    // Creating AGENTS.md later hides CLAUDE.md, so the instructions are gone.
    const agents = write(path.join(home, ".config", "opencode", "AGENTS.md"), "# Mine\n");
    expect(instructions()).toEqual([agents]);
  });
});

describe("template filling", () => {
  it("b72a31c: fillTemplate inserts any value literally, $ replacement patterns included", () => {
    expect(fillTemplate("A {{x}} B {{y}} {{missing}}", { x: "cost $& and $$5 $' $`", y: "ok" }))
      .toBe("A cost $& and $$5 $' $` B ok {{missing}}");
    fc.assert(fc.property(fc.string(), (value) => fillTemplate("{{x}}", { x: value }) === value));
  });
});

describe("recall hook ownership", () => {
  const ours = "'/opt/node' '/opt/cli-entry.js' 'hook' --context-eng-recall";
  const config = (command: string) => JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command }] }] } });
  const owned = (command: string) => hasCommandHook(config(command), "UserPromptSubmit", RECALL_OWNER_FLAG);

  it("77ef785: the owner flag survives any shell suffix, and removal still finds it", () => {
    fc.assert(fc.property(fc.string(), (suffix) => {
      const command = `${ours} ${suffix}`;
      const removed = mergeCommandHookConfig(config(command), undefined, "UserPromptSubmit", RECALL_OWNER_FLAG);
      return owned(command) && removed === "{}\n";
    }));
  });

  it("77ef785: a lookalike flag inside a quoted word is not ours", () => {
    fc.assert(fc.property(fc.string().filter((text) => !text.includes("'")), (text) => !owned(`'${text} ${RECALL_OWNER_FLAG} ${text}'`)));
  });

  it.skipIf(process.platform === "win32")("77ef785: refuses a Claude recall install when the project's shared settings.json already has one", () => {
    const root = tempDir();
    const project = path.join(root, "project");
    const entryPath = write(path.join(root, "entry.js"), "");
    const shared = write(path.join(project, ".claude", "settings.json"), config("x --context-eng-recall"));
    const options = {
      harness: "claude" as const, mode: "manual" as const, scope: "global" as const, home: root, projectPath: project,
      runtime: { nodePath: process.execPath, entryPath },
    };
    expect(() => installRecallHooks(options)).toThrow(`already installed in ${shared}`);
    expect(() => installRecallHooks({ ...options, scope: "project" })).toThrow(`already installed in ${shared}`);
    expect(existsSync(path.join(root, ".claude", "settings.json"))).toBe(false);
    expect(existsSync(path.join(project, ".claude", "settings.local.json"))).toBe(false);
    expect(readFileSync(shared, "utf8")).toBe(config("x --context-eng-recall"));
  });

  it.skipIf(process.platform === "win32")("7a63b1e: reinstalling global recall from a symlinked home folder is not a duplicate", () => {
    const real = tempDir();
    const home = path.join(tempDir(), "home-link");
    symlinkSync(real, home);
    const options = {
      harness: "codex" as const, mode: "manual" as const, scope: "global" as const, home, projectPath: home,
      runtime: { nodePath: process.execPath, entryPath: write(path.join(real, "entry.js"), "") },
    };
    installRecallHooks(options);
    expect(installRecallHooks({ ...options, mode: "automatic" })).toEqual([path.join(home, ".codex", "hooks.json")]);
  });

  // With the project folder being home through a symlink, the "other" hook file is this one under another spelling.
  it.skipIf(process.platform === "win32").each([
    { harness: "codex", first: "global", then: "project", config: ".codex/hooks.json" },
    { harness: "codex", first: "project", then: "global", config: ".codex/hooks.json" },
    { harness: "claude", first: "global", then: "global", config: ".claude/settings.json" },
  ] as const)("7a63b1e: $harness recall at $then scope after $first, project = symlinked home, keeps one hook", ({ harness, first, then, config }) => {
    const real = tempDir();
    const home = path.join(tempDir(), "home-link");
    symlinkSync(real, home);
    const options = {
      harness, mode: "manual" as const, scope: first, home, projectPath: home,
      runtime: { nodePath: process.execPath, entryPath: write(path.join(real, "entry.js"), "") },
    };
    installRecallHooks(options);
    installRecallHooks({ ...options, scope: then, mode: "automatic" });
    expect(readFileSync(path.join(real, config), "utf8").split(RECALL_OWNER_FLAG)).toHaveLength(2);
  });
});

describe("doctor reads configs like init", () => {
  it("4c00dc1: doctor reports an unreadable config instead of treating it as missing", () => {
    const home = tempDir();
    mkdirSync(path.join(home, ".claude.json"));
    expect(runDoctor({ home, projectPath: tempDir(), exists: good })).toEqual([{
      level: "error", file: path.join(home, ".claude.json"), what: "MCP server", message: expect.stringContaining("EISDIR"),
    }]);
  });

  it("4c00dc1: doctor reads the Codex server under every header init recognizes", async () => {
    for (const header of ["[mcp_servers . context-eng]", "[mcp_servers.'context-eng'] # ours", '[ mcp_servers."context-eng" ]']) {
      const home = tempDir();
      write(path.join(home, ".codex", "config.toml"), `${header}\ncommand = "npx"\nargs = ["-y", "context-eng", "mcp"]\n`);
      expect(runDoctor({ home, projectPath: tempDir(), exists: good }).map((item) => item.level)).toEqual(["warn"]);
      expect((await install(home)).hosts[2]).toMatchObject({ status: "unchanged" });
    }
  });

  it("4c00dc1: doctor flags a non-object context-eng entry that init would keep", async () => {
    const home = tempDir();
    write(path.join(home, ".claude.json"), JSON.stringify({ mcpServers: { "context-eng": "npx context-eng mcp" } }));
    expect(runDoctor({ home, projectPath: tempDir(), exists: good })).toMatchObject([
      { level: "error", what: "MCP server", message: "the context-eng entry must be a JSON object" },
    ]);
    expect((await install(home)).hosts[1]).toMatchObject({ status: "kept" });
  });
});
