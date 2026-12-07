import fc from "fast-check";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { promptHookSetup } from "../../src/cli/init.js";
import { mcpLaunch, usesPackageRunner } from "../../src/hosts/harness.js";

const ROOT = path.resolve(import.meta.dirname, "../..");

describe("cli regressions", () => {
  it("68f0049 / a1454e5: cli-entry keeps its node shebang, so sh never runs it as a script", () => {
    expect(readFileSync(path.join(ROOT, "src/cli-entry.ts"), "utf8").split("\n")[0]).toBe("#!/usr/bin/env node");
  });

  it("68f0049 / a1454e5: a durable install launches node + cli-entry.js directly, never through npx", () => {
    const file = fc.stringMatching(/^\/[a-z0-9/._-]{1,40}$/);
    fc.assert(fc.property(file, file, fc.boolean(), fc.constantFrom<NodeJS.Platform>("darwin", "linux", "win32"),
      (nodePath, entryPath, hasNpx, platform) => {
        const launch = mcpLaunch(() => hasNpx, { nodePath, entryPath }, platform);
        expect(launch).toEqual({ command: nodePath, args: [entryPath, "mcp"] });
        expect(usesPackageRunner([launch.command, ...launch.args])).toBe(false);
      }));
  });

  it.skipIf(process.platform === "win32")("031d00d: every hook wizard question ends in a space before the answer", async () => {
    const questions: string[] = [];
    const answers = ["yes", "manual", "no", "no"];
    await promptHookSetup({ ask: async (question) => { questions.push(question); return answers.shift() ?? ""; } });
    expect(questions).toHaveLength(4);
    for (const question of questions) expect(question.endsWith(" ")).toBe(true);
  });
});
