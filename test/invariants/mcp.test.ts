import fc from "fast-check";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_MEMORY_TOKENS, STATEMENT_CHECK_TOKENS } from "../../src/constants/limits.js";
import type { Jev } from "../../src/mcp/server.js";
import { approxTokens } from "../../src/memory/tokens.js";
import { readStatementCheck } from "../../src/retrieval/statement.js";
import { TypeSafeError } from "../../src/retrieval/typesafe.js";
import { makeFolders, openInProcessServer, type InProcessServer } from "../mcp/harness.js";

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

function fakeJev(state: JevState, asked: string[]): Jev {
  return {
    available: () => state.kind !== "no-key",
    evaluate: async () => [],
    oneStatementProbability: async (content) => {
      asked.push(content);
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

            const isLong = tokens > STATEMENT_CHECK_TOKENS && tokens <= MAX_MEMORY_TOKENS;
            const shouldAsk = setting === "on" && isLong && state.kind !== "no-key";
            const refused = shouldAsk && state.kind === "answers" && state.probability <= 0.5;
            const error = tokens > MAX_MEMORY_TOKENS ? "TOO_LONG" : refused ? "NOT_ONE_STATEMENT" : undefined;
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

describe("a tool call keeps its own project, whatever other calls do meanwhile", () => {
  let folders: ReturnType<typeof makeFolders>;
  let projects: string[];
  beforeEach(() => {
    folders = makeFolders();
    projects = ["a", "b", "c"].map((name) => path.join(folders.plain, name));
    for (const project of projects) mkdirSync(project);
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    folders.cleanup();
  });
  /** Jev answers, or fails, only when the test says so. */
  const heldJev = (fails: boolean) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    let waiting = 0;
    const answer = async <T>(value: T): Promise<T> => {
      waiting += 1;
      await held;
      if (fails) throw new TypeSafeError("offline");
      return value;
    };
    const jev: Jev = {
      available: () => true,
      evaluate: (_query, hits) => answer(hits.map(() => 1)),
      oneStatementProbability: () => answer(1),
    };
    return { jev, release, untilWaiting: (count: number) => vi.waitFor(() => expect(waiting).toBe(count)) };
  };
  const open = (jev?: Jev) => openInProcessServer({
    cwd: folders.plain, home: folders.home, contextHome: folders.contextHome, ...(jev === undefined ? {} : { jev }),
  });
  const contentsOf = async (server: InProcessServer, projectPath: string) =>
    (await server.call("memory_map", { projectPath, scope: "project" })).text;

  it("puts every parallel memory in the project it named, for any mix of projects", async () => {
    let run = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(fc.nat({ max: 2 }), { minLength: 1, maxLength: 8 }), async (targets) => {
        run += 1;
        const server = await open();
        try {
          const name = (index: number) => `Marker r${run}i${index}x.`;
          await Promise.all(targets.map((target, index) =>
            server.call("memory_create", { projectPath: projects[target], category: "decision", content: name(index) })));
          for (const [project, projectPath] of projects.entries()) {
            const map = await contentsOf(server, projectPath);
            targets.forEach((target, index) => expect(map.includes(name(index))).toBe(target === project));
          }
        } finally {
          await server.close();
        }
      }),
      { numRuns: 30 },
    );
  });

  it.each([{ fails: false }, { fails: true }])("a create or edit waiting for Jev (fails: $fails) lands in the project it started in", async ({ fails }) => {
    const { jev, release, untilWaiting } = heldJev(fails);
    const server = await open(jev);
    try {
      const [first, second] = projects as [string, string];
      const { memory } = await server.json<{ memory: { id: string } }>("memory_create", { projectPath: first, category: "decision", content: "Placeholder." });
      const pending = [
        server.call("memory_create", { category: "decision", content: `Created ${words(300)}` }),
        server.call("memory_edit", { id: memory.id, content: `Edited ${words(300)}` }),
      ];
      await untilWaiting(2);
      await server.call("memory_bind", { projectPath: second });
      release();
      for (const result of await Promise.all(pending)) expect(result.isError).toBe(false);
      expect(await contentsOf(server, first)).toMatch(/Created word[\s\S]*Edited word|Edited word[\s\S]*Created word/);
      expect(await contentsOf(server, second)).not.toMatch(/Created|Edited/);
    } finally {
      await server.close();
    }
  });

  it.each([{ fails: false }, { fails: true }])("a search waiting for Jev (fails: $fails) answers from the project it started in", async ({ fails }) => {
    const { jev, release, untilWaiting } = heldJev(fails);
    const server = await open(jev);
    try {
      const [first, second] = projects as [string, string];
      await server.call("memory_create", { projectPath: first, category: "decision", content: "Login uses cookies." });
      await server.call("memory_create", { projectPath: second, category: "decision", content: "Login uses tokens." });
      const search = server.call("memory_search", { projectPath: first, query: "login" });
      await untilWaiting(1);
      await server.call("memory_bind", { projectPath: second });
      release();
      const { text } = await search;
      expect(text).toContain("Login uses cookies.");
      expect(text).not.toContain("Login uses tokens.");
    } finally {
      await server.close();
    }
  });
});
