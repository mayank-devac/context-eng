import { describe, expect, it } from "vitest";
import { parseCommand, UsageError } from "../../src/cli/commands.js";

const parse = (line: string) => parseCommand(line.split(" ").filter(Boolean));

describe("parseCommand", () => {
  it("fills every default so handlers never see a missing flag", () => {
    expect(parse("recall --query login")).toEqual({
      name: "recall", query: "login", project: undefined, scope: "both", limit: 50, local: false,
    });
    expect(parse("hook --harness codex")).toEqual({
      name: "hook", harness: "codex", mode: "manual", project: undefined, local: false,
    });
    expect(parse("mcp")).toEqual({ name: "mcp", project: undefined });
    expect(parse("init --yes")).toEqual({ name: "init", project: undefined, yes: true });
    expect(parse("doctor --help")).toEqual({ name: "help" });
  });

  it("picks the init form from --recall, --postsession or a --<host>-only flag", () => {
    expect(parse("init --recall automatic --harness claude")).toMatchObject({
      name: "init-hooks", setup: { kind: "recall", mode: "automatic" }, hosts: ["claude"], scope: "global",
    });
    expect(parse("init --postsession on --codex-only")).toMatchObject({
      name: "init-hooks", setup: { kind: "postsession", enabled: true }, hosts: ["codex"],
      notices: ["--postsession on is deprecated; installing manual postsession. Use --postsession manual."],
    });
    expect(parse("init --recall off")).toMatchObject({ name: "init-hooks", hosts: undefined });
    expect(parse("init --claude-only --cursor-only --codex-only --project /repo")).toEqual({
      name: "init-pointers", hosts: ["codex", "cursor", "claude"], scope: "project", project: "/repo",
    });
  });

  it.each([
    ["mcp --scope global", "mcp does not accept --scope. It accepts: --project"],
    ["doctor --yes", "doctor does not accept --yes. It accepts: --project"],
    ["recall --query x --yes", "recall does not accept --yes"],
    ["recall --query x --codex-only", "recall does not accept --codex-only"],
    ["hook --harness claude --scope global", "hook does not accept --scope"],
    ["postsession --harness claude --local", "postsession does not accept --local"],
    ["init --query x", "init does not accept --query"],
    ["init --harness claude", "Hook configuration flags require init --recall, --postsession, or --prompt-reframe"],
    ["init --codex-only --harness codex", "Hook configuration flags require init --recall, --postsession, or --prompt-reframe"],
    ["init --recall manual --postsession manual", "Configure recall, postsession, and prompt-reframe separately"],
    ["init --postsession manual --prompt-reframe manual", "Configure recall, postsession, and prompt-reframe separately"],
    ["init --prompt-reframe manual --local", "prompt-reframe uses the harness model; --local only applies to recall"],
    ["init --prompt-reframe manual --cursor-only", "This integration supports Claude Code, Codex, and OpenCode; select one with --harness"],
    ["prompt-enhance --harness claude --project /tmp", "prompt-enhance does not accept --project"],
    ["init --recall manual --cursor-only", "This integration supports Claude Code, Codex, and OpenCode; select one with --harness"],
    ["init --postsession manual --local", "postsession uses the harness model; --local only applies to recall"],
    ["init --recall manual --mode automatic", "init --recall does not accept --mode"],
  ])("refuses a flag the command does not take: %s", (line, message) => {
    expect(() => parse(line)).toThrow(message);
  });

  it.each([
    ["recall", "recall requires --query <text>"],
    ["recall --query x --limit 2.5", "--limit must be an integer from 1 to 50"],
    ["recall --query x --scope all", "--scope must be global, project, or both"],
    ["hook", "hook requires --harness claude or codex"],
    ["hook --harness cursor", "recall hooks support --harness claude or codex"],
    ["postsession", "postsession requires --harness claude or codex"],
    ["init --recall sometimes", "recall mode must be manual, automatic, or off"],
    ["init --recall manual --scope both", "hook setup scope must be global or project"],
    ["init --recall manual --scope project", "project hook setup requires --project <path>"],
    ["init --recall manual --harness cursor", "hook setup supports --harness claude, codex, or opencode"],
    ["init --recall manual --harness codex --claude-only", "use --harness or the --*-only flags, not both"],
    ["init --recall automatic --opencode-only", "OpenCode has no prompt hook, so its recall is manual only"],
    ["init --cursor-only --scope everywhere", "scope must be one of: global, project, both"],
  ])("validates flag values at the boundary: %s", (line, message) => {
    expect(() => parse(line)).toThrow(message);
  });

  it("treats a blank --query as missing", () => {
    expect(() => parseCommand(["recall", "--query", "   "])).toThrow("recall requires --query <text>");
  });

  it.each(["", "recall mcp", "serve", "recall --unknown", "recall --query"])("prints usage for %j", (line) => {
    expect(() => parse(line)).toThrow(UsageError);
  });
});
