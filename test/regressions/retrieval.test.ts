import fc from "fast-check";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recallHook } from "../../src/hosts/recall-hook.js";
import type { RecallHarness } from "../../src/hosts/specs.js";
import { Engine } from "../../src/memory/engine.js";

// A keychain that never answers, like a locked macOS keychain waiting on its unlock dialog.
const keychain = vi.hoisted(() => ({ reads: [] as Array<AbortSignal | undefined> }));
vi.mock("@napi-rs/keyring", () => ({
  AsyncEntry: class {
    getPassword(signal?: AbortSignal): Promise<string> {
      keychain.reads.push(signal);
      return new Promise<string>(() => undefined);
    }
  },
}));

let home: string;
let project: string;

beforeEach(() => {
  const root = mkdtempSync(path.join(os.tmpdir(), "ce-retrieval-regression-"));
  home = path.join(root, "memory");
  project = path.join(root, "project");
  mkdirSync(project);
  keychain.reads.length = 0;
  vi.stubEnv("TYPESAFE_API_KEY", undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(path.dirname(home), { recursive: true, force: true });
});

const prompt = (text: string) => ({ hook_event_name: "UserPromptSubmit", cwd: project, prompt: text });

describe("retrieval regressions", () => {
  it("f292ae0: caps the recall hook's keychain read at 500 ms and answers from local search", async () => {
    const engine = new Engine({ home, projectPath: project });
    engine.create({ scope: "project", category: "decision", content: "Login uses secure cookies." });
    engine.close();
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    vi.useFakeTimers();

    let output: string | undefined;
    const hook = recallHook(prompt("Fix the login flow"), { harness: "claude", mode: "automatic", home })
      .then((text) => (output = text));
    await vi.advanceTimersByTimeAsync(499);
    expect(output).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await hook;

    expect(output).toContain("Login uses secure cookies.");
    expect(keychain.reads).toHaveLength(1);
    expect(keychain.reads[0]?.aborted).toBe(true);
    expect(stderr).toHaveBeenCalledWith(
      "TypeSafe keychain unreadable. Search will stay local. OS keychain did not answer within 500 ms.\n",
    );
  }, 2_000);

  it("f292ae0: automatic recall skips host commands, one-word replies and blank prompts", async () => {
    const evaluate = vi.fn(async () => [0.9]);
    const recallCommand = /^(?:\/recall|\$recall|\[\$?recall\])/;
    const word = fc.stringMatching(/^\S+$/);
    const space = fc.stringMatching(/^\s*$/);
    const skipped = fc.oneof(
      fc.tuple(space, word, space).map((parts) => parts.join("")),
      fc.tuple(space, fc.constantFrom("/", "$"), fc.string()).map((parts) => parts.join("")),
    ).filter((text) => !recallCommand.test(text.trim()));

    await fc.assert(fc.asyncProperty(fc.constantFrom<RecallHarness>("claude", "codex"), skipped, async (harness, text) => {
      expect(await recallHook(prompt(text), { harness, mode: "automatic", home, evaluator: { evaluate } })).toBe("");
    }));
    expect(evaluate).not.toHaveBeenCalled();
    expect(existsSync(home)).toBe(false);
  });
});
