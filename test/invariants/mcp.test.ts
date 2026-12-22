import fc from "fast-check";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Jev } from "../../src/mcp/server.js";
import { MAX_TOKENS, STATEMENT_CHECK_TOKENS } from "../../src/memory/categories.js";
import { approxTokens } from "../../src/memory/tokens.js";
import { readStatementCheck } from "../../src/retrieval/statement.js";
import { TypeSafeError } from "../../src/retrieval/typesafe.js";
import { makeFolders, openInProcessServer } from "../mcp/harness.js";

const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
  name: string;
  version: string;
};

describe("invariant 11: the MCP server reports the package version", () => {
  it("the version in the MCP handshake equals package.json's version", async () => {
    const folders = makeFolders();
    const server = await openInProcessServer({ cwd: folders.plain, home: folders.home, contextHome: folders.contextHome });
    try {
      expect(server.client.getServerVersion()).toMatchObject({ name: manifest.name, version: manifest.version });
    } finally {
      await server.close();
      folders.cleanup();
    }
  });
});

type JevState = { kind: "no-key" } | { kind: "fails" } | { kind: "answers"; probability: number };

function fakeJev(state: JevState, asked: string[], wait?: Promise<void>): Jev {
  return {
    available: () => state.kind !== "no-key",
    evaluate: async () => [],
    oneStatementProbability: async (content) => {
      asked.push(content);
      await wait;
      if (state.kind !== "answers") throw new TypeSafeError("offline");
      return state.probability;
    },
  };
}

const words = (count: number) => Array.from({ length: count }, () => "word").join(" ");

describe("one-statement check on memory writes", () => {
  let folders: ReturnType<typeof makeFolders>;
  beforeEach(() => {
    folders = makeFolders();
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    folders.cleanup();
  });
  const open = (jev: Jev, statementCheck: "on" | "off" = "on") =>
    openInProcessServer({ cwd: folders.plain, home: folders.home, contextHome: folders.contextHome, jev, statementCheck });
  const stored = (index: string) => index.includes("word word");

  it("asks Jev only about long texts, and refuses only on its no, for any length, answer and setting", async () => {
    const stateArb = fc.oneof(
      fc.constant<JevState>({ kind: "no-key" }),
      fc.constant<JevState>({ kind: "fails" }),
      fc.record({ kind: fc.constant("answers" as const), probability: fc.constantFrom(0, 0.3, 0.5, 0.51, 1) }),
    );
    // Word counts around both limits (250 and 800 tokens), plus anything between.
    const countArb = fc.oneof(fc.integer({ min: 1, max: 700 }), fc.integer({ min: 190, max: 194 }), fc.integer({ min: 613, max: 617 }));
    await fc.assert(
      fc.asyncProperty(countArb, stateArb, fc.constantFrom("on" as const, "off" as const), fc.constantFrom("create", "edit"),
        async (count, state, setting, tool) => {
          const asked: string[] = [];
          const server = await open(fakeJev(state, asked), setting);
          try {
            const content = words(count);
            const tokens = approxTokens(content);
            const target = { scope: "project", category: "decision", projectPath: folders.repo };
            let args: Record<string, unknown> = { ...target, content };
            if (tool === "edit") {
              const memory = await server.json<{ memory: { id: string } }>("memory_create", { ...target, content: "Placeholder." });
              args = { id: memory.memory.id, content };
            }
            const result = await server.call(`memory_${tool}`, args);

            const isLong = tokens > STATEMENT_CHECK_TOKENS && tokens <= MAX_TOKENS;
            const shouldAsk = setting === "on" && isLong && state.kind !== "no-key";
            const refused = shouldAsk && state.kind === "answers" && state.probability <= 0.5;
            const error = tokens > MAX_TOKENS ? "TOO_LONG" : refused ? "NOT_ONE_STATEMENT" : undefined;
            expect(asked).toEqual(shouldAsk ? [content] : []);
            expect(result.isError).toBe(error !== undefined);
            if (error !== undefined) expect(result.text).toContain(error);
          } finally {
            await server.close();
          }
        }),
      { numRuns: 60 },
    );
  });

  it.each(["memory_create", "memory_edit"])("%s never writes to a project bound while Jev was answering", async (tool) => {
    let answer = () => {};
    const wait = new Promise<void>((resolve) => { answer = resolve; });
    const asked: string[] = [];
    const server = await open(fakeJev({ kind: "answers", probability: 1 }, asked, wait));
    try {
      await server.call("memory_bind", { projectPath: folders.repo });
      const { memory } = await server.json<{ memory: { id: string } }>("memory_create", { category: "decision", content: "Placeholder." });
      const pending = server.call(tool, tool === "memory_create"
        ? { category: "decision", content: words(300) }
        : { id: memory.id, content: words(300) });
      await vi.waitFor(() => expect(asked).toHaveLength(1));
      await server.call("memory_bind", { projectPath: folders.plain });
      answer();
      expect(await pending).toMatchObject({ isError: true, text: expect.stringContaining("PROJECT_CHANGED") as string });
      for (const projectPath of [folders.repo, folders.plain]) {
        expect(stored((await server.call("memory_map", { projectPath })).text)).toBe(false);
      }
    } finally {
      await server.close();
    }
  });

  it("reads the off switch and refuses any other value", () => {
    expect(readStatementCheck({})).toBe("on");
    expect(readStatementCheck({ CONTEXT_ENG_STATEMENT_CHECK: "" })).toBe("on");
    expect(readStatementCheck({ CONTEXT_ENG_STATEMENT_CHECK: " OFF " })).toBe("off");
    fc.assert(fc.property(fc.string(), (value) => {
      fc.pre(!["", "on", "off"].includes(value.trim().toLowerCase()));
      expect(() => readStatementCheck({ CONTEXT_ENG_STATEMENT_CHECK: value })).toThrow("must be on or off");
    }));
  });
});
