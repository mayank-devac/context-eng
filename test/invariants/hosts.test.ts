// Properties every host installer must keep (docs/invariants.md, items 8, 9 and 10).
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { upsertMarkedBlock } from "../../src/cli/pointers.js";
import {
  MARKER_END, MARKER_START, POSTSESSION_OWNER, POSTSESSION_OWNER_FLAG, RECALL_OWNER, RECALL_OWNER_FLAG,
  PROMPT_REFRAME_OWNER,
} from "../../src/constants/strings.js";
import { installHosts, upsertCodexServer, upsertMcpJson, upsertOpencodeJson } from "../../src/hosts/harness.js";
import { installPromptReframe, installRecallHooks, mergeCommandHookConfig } from "../../src/hosts/hook-install.js";
import { installOpencodeCommand } from "../../src/hosts/opencode.js";
import type { FileOps } from "../../src/hosts/owned-files.js";
import { installPostsessionHook } from "../../src/hosts/postsession.js";
import { readOptional, writeConfigAtomically } from "../../src/lib/fs.js";
import { plainObject } from "../../src/lib/json-config.js";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ce-invariants-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const name = fc.stringMatching(/^[a-z][a-z0-9_]{0,6}$/);
const json = fc.jsonValue({ maxDepth: 2 });

interface Installer {
  label: string;
  owner: string;
  files: (home: string) => string[];
  config?: (home: string) => string;
  run: (home: string, enabled: boolean, fileOps: Partial<FileOps>) => string[];
}

const runtime = { nodePath: process.execPath, entryPath: fileURLToPath(import.meta.url) };
const skill = (home: string, root: string, kind: string, ...files: string[]) => files.map((file) => path.join(home, root, "skills", kind, file));

const INSTALLERS: Installer[] = [
  {
    label: "codex recall", owner: RECALL_OWNER, config: (home) => path.join(home, ".codex", "hooks.json"),
    files: (home) => skill(home, ".agents", "recall", "SKILL.md", "agents/openai.yaml"),
    run: (home, enabled, fileOps) =>
      installRecallHooks({ harness: "codex", mode: enabled ? "manual" : "off", scope: "global", home, projectPath: home, runtime, fileOps }),
  },
  {
    label: "claude recall", owner: RECALL_OWNER, config: (home) => path.join(home, ".claude", "settings.json"),
    files: (home) => skill(home, ".claude", "recall", "SKILL.md"),
    run: (home, enabled, fileOps) =>
      installRecallHooks({ harness: "claude", mode: enabled ? "automatic" : "off", scope: "global", home, projectPath: home, runtime, fileOps }),
  },
  {
    label: "codex postsession", owner: POSTSESSION_OWNER, config: (home) => path.join(home, ".codex", "hooks.json"),
    files: (home) => skill(home, ".agents", "postsession", "SKILL.md", "agents/openai.yaml"),
    run: (home, enabled, fileOps) => installPostsessionHook({ harness: "codex", enabled, scope: "global", home, projectPath: home, fileOps }),
  },
  {
    label: "claude postsession", owner: POSTSESSION_OWNER, config: (home) => path.join(home, ".claude", "settings.json"),
    files: (home) => skill(home, ".claude", "postsession", "SKILL.md"),
    run: (home, enabled, fileOps) => installPostsessionHook({ harness: "claude", enabled, scope: "global", home, projectPath: home, fileOps }),
  },
  {
    label: "codex prompt-reframe", owner: PROMPT_REFRAME_OWNER, config: (home) => path.join(home, ".codex", "hooks.json"),
    files: (home) => skill(home, ".agents", "prompt-reframe", "SKILL.md", "agents/openai.yaml"),
    run: (home, enabled, fileOps) => installPromptReframe({ harness: "codex", enabled, scope: "global", home, projectPath: home, runtime, fileOps }),
  },
  {
    label: "claude prompt-reframe", owner: PROMPT_REFRAME_OWNER, config: (home) => path.join(home, ".claude", "settings.json"),
    files: (home) => skill(home, ".claude", "prompt-reframe", "SKILL.md"),
    run: (home, enabled, fileOps) => installPromptReframe({ harness: "claude", enabled, scope: "global", home, projectPath: home, runtime, fileOps }),
  },
  ...(["recall", "postsession", "prompt-reframe"] as const).map((command): Installer => ({
    label: `opencode ${command}`, owner: { recall: RECALL_OWNER, postsession: POSTSESSION_OWNER, "prompt-reframe": PROMPT_REFRAME_OWNER }[command],
    files: (home) => [path.join(home, ".config", "opencode", "commands", `${command}.md`)],
    run: (home, enabled, fileOps) => installOpencodeCommand({ name: command, enabled, scope: "global", home, projectPath: home, env: {}, fileOps }),
  })),
];

/** A user's hook config holding one handler of each owner and settings of their own. */
const USER_CONFIG = JSON.stringify({ theme: "dark", hooks: {
  UserPromptSubmit: [{ hooks: [{ type: "command", command: `old ${RECALL_OWNER_FLAG}` }, { type: "command", command: "mine" }] }],
  Stop: [{ hooks: [{ type: "command", command: `legacy ${POSTSESSION_OWNER_FLAG}` }] }],
} });

function write(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text, "utf8");
}

describe("invariant 8: marked-block upsert is idempotent and keeps the text outside the markers", () => {
  const text = fc.string().filter((value) => !value.includes("<!-- context-eng:"));

  it("holds with or without an existing block", () => {
    fc.assert(fc.property(text, text, fc.option(text, { nil: undefined }), text, (before, after, old, body) => {
      const unit = `${MARKER_START}\n${body}\n${MARKER_END}`;
      const existing = old === undefined ? before : `${before}${MARKER_START}${old}${MARKER_END}${after}`;
      const once = upsertMarkedBlock(existing, `${unit}\n`);
      expect(upsertMarkedBlock(once, `${unit}\n`)).toBe(once);
      // Replacing keeps both sides as written; appending tidies the gap before the new block.
      const head = old !== undefined ? before : before.trim() === "" ? "" : `${before.trimEnd()}\n\n`;
      const tail = old !== undefined ? after : "";
      const at = once.indexOf(unit);
      expect(once.slice(0, at)).toBe(head);
      expect(once.slice(at + unit.length)).toBe(tail.endsWith("\n") ? tail : `${tail}\n`);
    }));
  });
});

describe("invariant 8 with stray markers in the user's text (counterexamples from phase 2)", () => {
  // A lone start marker, or an end marker before any start, must never be taken for our block.
  const stray = fc.array(fc.oneof(fc.string().filter((value) => !value.includes("<!-- context-eng:")),
    fc.constant(MARKER_START), fc.constant(MARKER_END)), { maxLength: 6 }).map((parts) => parts.join("\n"));

  it("is idempotent and never deletes the user's text, for any mix of stray markers", () => {
    fc.assert(fc.property(stray, fc.string().filter((value) => !value.includes("<!-- context-eng:")), (existing, body) => {
      const block = `${MARKER_START}\n${body}\n${MARKER_END}\n`;
      const once = upsertMarkedBlock(existing, block);
      expect(upsertMarkedBlock(once, block)).toBe(once);
      expect(once.split(MARKER_START).length - 1).toBeGreaterThanOrEqual(1);
    }));
  });

  it.each([
    ["a lone start marker", `a\n${MARKER_START}\nb`],
    ["an end marker before a start marker", `x\n${MARKER_END}\ny\n${MARKER_START}\nz`],
  ])("keeps the user's text around %s", (_, existing) => {
    const block = `${MARKER_START}\nours\n${MARKER_END}\n`;
    const twice = upsertMarkedBlock(upsertMarkedBlock(existing, block), block);
    expect(twice.startsWith(existing.trimEnd())).toBe(true);
    expect(twice.split("ours").length - 1).toBe(1);
  });
});

describe.skipIf(process.platform === "win32")("invariant 9: installers only change their own files and roll back on failure", () => {
  it("holds for every installer, starting state and failure point", () => {
    const state = fc.constantFrom("absent", "owned", "foreign");
    fc.assert(fc.property(
      fc.constantFrom(...INSTALLERS), fc.boolean(), fc.tuple(state, state), fc.boolean(), fc.option(fc.nat(3), { nil: undefined }),
      (installer, enabled, states, withConfig, failAt) => {
        const home = tempDir();
        const files = installer.files(home);
        files.forEach((file, index) => {
          if (states[index] === "owned") write(file, `${installer.owner} old\n`);
          if (states[index] === "foreign") write(file, "the user's own file\n");
        });
        const config = installer.config?.(home);
        if (config !== undefined && withConfig) write(config, USER_CONFIG);
        const watched = [...files, ...(config === undefined ? [] : [config])];
        const before = watched.map(readOptional);
        let calls = 0;
        const fail = () => {
          if (calls++ === failAt) throw new Error("injected failure");
        };
        const fileOps: Partial<FileOps> = {
          write: (file, content) => { fail(); writeConfigAtomically(file, content); },
          remove: (file) => { fail(); unlinkSync(file); },
        };
        let outcome: "ok" | "refused" | "rolled back" = "ok";
        try {
          installer.run(home, enabled, fileOps);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (message.includes("A different")) outcome = "refused";
          else if (message.includes("Rollback restored completed files")) outcome = "rolled back";
          else throw error;
        }
        const after = watched.map(readOptional);
        const foreign = files.some((_, index) => states[index] === "foreign");
        files.forEach((_, index) => {
          if (states[index] === "foreign") expect(after[index]).toBe(before[index]);
        });
        if (outcome !== "ok") expect(after).toEqual(before);
        if (outcome === "refused") expect(enabled && foreign).toBe(true);
        if (outcome === "ok" && !foreign) {
          files.forEach((_, index) => (enabled ? expect(after[index]).toContain(installer.owner) : expect(after[index]).toBeNull()));
        }
        if (outcome === "ok" && config !== undefined && withConfig) expect(JSON.parse(after.at(-1) ?? "{}")).toMatchObject({ theme: "dark" });
        rmSync(home, { recursive: true, force: true });
      },
    ), { numRuns: 200 });
  });
});

describe("invariant 10: config edits keep unrelated keys", () => {
  const server = { command: "node", args: ["cli-entry.js", "mcp"] };
  const without = (object: Record<string, unknown>, key: string) => Object.fromEntries(Object.entries(object).filter(([name]) => name !== key));
  // What the file holds after a write (JSON has no -0), so comparisons see the same values the config does.
  const roundTrip = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

  it("upsertMcpJson keeps every other setting and server", () => {
    fc.assert(fc.property(fc.dictionary(name, json), fc.option(fc.dictionary(name, json), { nil: undefined }), (root, servers) => {
      const input = roundTrip(servers === undefined ? root : { ...root, mcpServers: servers });
      const next = JSON.parse(upsertMcpJson(JSON.stringify(input), server)) as Record<string, unknown>;
      expect(without(next, "mcpServers")).toEqual(without(input, "mcpServers"));
      expect(next.mcpServers).toEqual({ ...(plainObject(input.mcpServers) ? input.mcpServers : {}), "context-eng": server });
    }));
  });

  it("upsertOpencodeJson keeps every other setting and server in both config shapes", () => {
    const local = { type: "local", command: ["node", "cli-entry.js", "mcp"] };
    fc.assert(fc.property(fc.dictionary(name, json), fc.dictionary(name, json), fc.option(fc.dictionary(name, json), { nil: undefined }),
      (root, mcp, v2) => {
        const input = roundTrip({ ...root, mcp: v2 === undefined ? mcp : { ...mcp, servers: v2 } });
        const next = JSON.parse(upsertOpencodeJson(JSON.stringify(input), local)) as typeof input;
        expect(without(next, "mcp")).toEqual(without(input, "mcp"));
        const { servers } = input.mcp;
        expect(next.mcp).toEqual(plainObject(servers) && typeof servers.type !== "string"
          ? { ...without(input.mcp, "context-eng"), servers: { ...servers, "context-eng": local } }
          : { ...input.mcp, "context-eng": local });
      }));
  });

  it("upsertCodexServer keeps every other TOML table and key, and replaces only its own table", () => {
    const table = fc.tuple(name, fc.array(fc.tuple(name, name), { maxLength: 2 }))
      .map(([title, keys]) => [`[${title}]`, ...keys.map(([key, value]) => `${key} = "${value}"`)]);
    const body = ['command = "node"', 'args = ["cli-entry.js", "mcp"]'];
    const split = (text: string) => {
      const lines = text.split("\n").filter((line) => line !== "");
      const start = lines.indexOf("[mcp_servers.context-eng]");
      if (start === -1) return { ours: undefined, outside: lines };
      const found = lines.findIndex((line, index) => index > start && line.startsWith("["));
      const end = found === -1 ? lines.length : found;
      return { ours: lines.slice(start + 1, end), outside: [...lines.slice(0, start), ...lines.slice(end)] };
    };
    const outsideOurs = (text: string) => split(text).outside;
    fc.assert(fc.property(fc.array(table, { maxLength: 4 }), fc.option(fc.nat(4), { nil: undefined }), (tables, oursAt) => {
      const sections = [...tables];
      if (oursAt !== undefined) sections.splice(oursAt, 0, ["[mcp_servers.context-eng]", 'command = "old"']);
      const input = sections.map((lines) => lines.join("\n")).join("\n\n");
      const next = upsertCodexServer(input, body);
      expect(split(next).ours).toEqual(body);
      expect(outsideOurs(next)).toEqual(outsideOurs(input));
    }));
  });

  it("mergeCommandHookConfig keeps every other setting, event and handler", () => {
    const handler = fc.record({ type: fc.constant("command"), command: name });
    const groups = fc.array(fc.record({ matcher: name, hooks: fc.array(handler, { minLength: 1, maxLength: 2 }) }), { maxLength: 2 });
    fc.assert(fc.property(fc.dictionary(name, json), fc.dictionary(name.map((event) => `On${event}`), groups), groups, fc.boolean(),
      (root, otherEvents, prompt, install) => {
        const ours = { hooks: [{ type: "command", command: `x ${RECALL_OWNER_FLAG}` }] };
        const input = roundTrip({ ...root, hooks: { ...otherEvents, UserPromptSubmit: [...prompt, ours] } });
        const next = JSON.parse(mergeCommandHookConfig(JSON.stringify(input), install ? "new" : undefined, "UserPromptSubmit", RECALL_OWNER_FLAG)) as
          Record<string, unknown> & { hooks?: Record<string, unknown[]> };
        expect(without(next, "hooks")).toEqual(without(input, "hooks"));
        expect(without(next.hooks ?? {}, "UserPromptSubmit")).toEqual(otherEvents);
        const kept = next.hooks?.UserPromptSubmit ?? [];
        expect(kept.slice(0, prompt.length)).toEqual(prompt);
        expect(kept.length).toBe(prompt.length + (install ? 1 : 0));
      }));
  });
});

describe("replacing a JSON host's server launch keeps the user's settings on that server", () => {
  const configs = { claude: ".claude.json", cursor: ".cursor/mcp.json" } as const;

  it("changes only the launch, and a rerun changes nothing, for any settings", async () => {
    const settingsArb = fc.dictionary(name.filter((key) => !["command", "args", "type", "url"].includes(key)), json, { maxKeys: 3 });
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("claude" as const, "cursor" as const), settingsArb, fc.dictionary(name, name, { maxKeys: 3 }),
        async (id, settings, env) => {
          const home = tempDir();
          const file = path.join(home, configs[id]);
          mkdirSync(path.dirname(file), { recursive: true });
          const kept = JSON.parse(JSON.stringify({ ...settings, env })) as Record<string, unknown>;
          writeFileSync(file, JSON.stringify({ mcpServers: { "context-eng": { ...kept, command: "old", args: ["mcp"] } } }));
          const run = () => installHosts({
            home, hits: [{ id, installed: true, via: "test" }], selected: [id],
            hasCommand: () => true, confirmReplace: () => true,
          });
          expect((await run()).hosts[0]).toMatchObject({ status: "written" });
          const config = JSON.parse(readOptional(file)!) as { mcpServers: Record<string, Record<string, unknown>> };
          expect(config.mcpServers["context-eng"]).toMatchObject(kept);
          expect(config.mcpServers["context-eng"]!.command).not.toBe("old");
          expect((await run()).hosts[0]).toMatchObject({ status: "unchanged" });
        }),
    );
  });
});
