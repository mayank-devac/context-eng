import Database from "better-sqlite3";
import fc from "fast-check";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_FILTER_VALUE_LENGTH, MAX_HITS, MAX_MEMORY_TOKENS, MAX_READ_TOKENS } from "../../src/constants/limits.js";
import {
  AUTO_PROMOTE,
  CATEGORIES,
  canonicalCategory,
  displayCategory,
  isCategory,
  type Scope,
} from "../../src/memory/categories.js";
import { openCategoryDb } from "../../src/memory/db.js";
import { Engine } from "../../src/memory/engine.js";
import { normalizeLabel, parseLabels } from "../../src/memory/text.js";
import { approxTokens } from "../../src/memory/tokens.js";
import { categoryDatabases, expectEngineError, readDatabase, withEngine } from "../support/engine.js";

// Each run opens fresh SQLite files, so database-backed properties use fewer runs.
const DB_RUNS = { numRuns: 25 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const sentence = (index: number) => `Memory number ${index} keeps one claim.`;
const scopeArb = fc.constantFrom<Scope>("global", "project");
const categoryArb = fc.constantFrom("decision", "preference", "research", "Field Notes");
const customCategoryArb = fc.string({ unit: "grapheme", minLength: 1, maxLength: 16 }).filter(isCategory);
const labelArb = fc
  .oneof(fc.string({ maxLength: 8 }), fc.string({ unit: "binary", maxLength: 8 }))
  .filter((value) => normalizeLabel(value).length <= MAX_FILTER_VALUE_LENGTH);
const labelsArb = fc.array(labelArb, { maxLength: 4 });

describe("invariant 1 + 12: one database per memory, ids unique across databases", () => {
  const operationArb = fc.oneof(
    fc.record({ kind: fc.constant("create" as const), scope: scopeArb, category: categoryArb }),
    fc.record({ kind: fc.constant("move" as const), pick: fc.nat(), category: categoryArb }),
    fc.record({ kind: fc.constant("delete" as const), pick: fc.nat() }),
  );

  it("keeps every live memory in exactly one category database after any create/move/delete sequence", () => {
    fc.assert(
      fc.property(fc.array(operationArb, { maxLength: 20 }), (operations) =>
        withEngine((engine) => {
          const live = new Map<string, string>();
          operations.forEach((operation, index) => {
            if (operation.kind === "create") {
              const { memory } = engine.create({
                scope: operation.scope,
                category: operation.category,
                confirmNewCategory: true,
                content: sentence(index),
              });
              expect(memory.id).toMatch(UUID);
              live.set(memory.id, memory.category);
              return;
            }
            const ids = [...live.keys()];
            const id = ids[operation.pick % Math.max(ids.length, 1)];
            if (id === undefined) return;
            const category = live.get(id)!;
            if (operation.kind === "move") {
              const moved = engine.edit(category, id, { category: operation.category, confirmNewCategory: true });
              live.set(id, moved.category);
            } else {
              engine.demote(category, id);
              engine.delete(category, id);
              live.delete(id);
            }
          });
          const stored = categoryDatabases(engine).flatMap(({ file }) =>
            readDatabase<{ id: string }>(file, "SELECT id FROM memories").map((row) => row.id),
          );
          expect(stored.sort()).toEqual([...live.keys()].sort());
        }),
      ),
      DB_RUNS,
    );
  });

  it("leaves a memory in its source database when the move to another category fails", () => {
    withEngine((engine) => {
      const { memory } = engine.create({ scope: "project", category: "research", content: "Keep the source row.", tags: ["kept"] });
      engine.create({ scope: "project", category: "decision", content: "Open the destination." });
      const destination = new Database(engine.categoryDatabasePath("project", "decision"));
      // A row with the same id makes the destination insert fail inside the move transaction.
      destination
        .prepare(`INSERT INTO memories (id, project_id, category, content, created_at, updated_at) VALUES (?, 'x', 'decision', 'Clash.', 1, 1)`)
        .run(memory.id);
      destination.close();

      expect(() => engine.edit("research", memory.id, { category: "decision" })).toThrow();
      expect(engine.get("research", memory.id)).toEqual(memory);
      const research = engine.categoryDatabasePath("project", "research");
      expect(readDatabase(research, "SELECT value FROM memory_labels WHERE memory_id = ?", memory.id)).toEqual([{ value: "kept" }]);
      const decisionRows = readDatabase<{ content: string }>(
        engine.categoryDatabasePath("project", "decision"),
        "SELECT content FROM memories WHERE id = ?",
        memory.id,
      );
      expect(decisionRows).toEqual([{ content: "Clash." }]);
    });
  });

  it("finds any memory by id alone, in either scope and any category", () => {
    const specArb = fc.record({ scope: scopeArb, category: fc.oneof(categoryArb, customCategoryArb) });
    fc.assert(
      fc.property(fc.array(specArb, { minLength: 1, maxLength: 6 }), (specs) =>
        withEngine((engine) => {
          const created = specs.map(
            (spec, index) => engine.create({ ...spec, confirmNewCategory: true, content: sentence(index) }).memory,
          );
          for (const memory of created) expect(engine.locateById(memory.id)).toEqual(memory);
          expectEngineError(() => engine.locateById("no-such-id"), "NOT_FOUND");
        }),
      ),
      DB_RUNS,
    );
  });
});

describe("invariant 2: staging means chat_id = 'staging'; only built-in durable categories auto-promote", () => {
  const anyCategoryArb = fc.oneof(
    fc.constantFrom(...CATEGORIES),
    fc.constantFrom(...CATEGORIES).map((category) => ` ${category.toUpperCase()} `),
    customCategoryArb,
  );

  it("stages a memory exactly when its category is not a built-in durable one, on create and on move", () => {
    fc.assert(
      fc.property(fc.array(anyCategoryArb, { minLength: 1, maxLength: 5 }), anyCategoryArb, (categories, destination) =>
        withEngine((engine) => {
          const durable = (category: string) => AUTO_PROMOTE.has(canonicalCategory(category));
          for (const [index, category] of categories.entries()) {
            const created = engine.create({ scope: "project", category, confirmNewCategory: true, content: sentence(index) });
            expect(created.promoted).toBe(durable(category));
            expect(created.memory.staging).toBe(!durable(category));
            const moved = engine.edit(created.memory.category, created.memory.id, {
              category: destination,
              confirmNewCategory: true,
            });
            const expectedStaging = canonicalCategory(destination) === canonicalCategory(category)
              ? !durable(category)
              : !durable(destination);
            expect(moved.staging).toBe(expectedStaging);
          }
          for (const { category, file } of categoryDatabases(engine)) {
            for (const row of readDatabase<{ id: string; chat_id: string | null }>(file, "SELECT id, chat_id FROM memories")) {
              expect([null, "staging"]).toContain(row.chat_id);
              expect(engine.get(category, row.id).staging).toBe(row.chat_id === "staging");
              expect(engine.promote(category, row.id).staging).toBe(false);
              expect(engine.demote(category, row.id).staging).toBe(true);
            }
          }
        }),
      ),
      DB_RUNS,
    );
  });
});

describe("invariant 3: label rows equal the parsed label columns; FTS mirrors memories", () => {
  function expectLabelsInSync(engine: Engine): void {
    for (const { file } of categoryDatabases(engine)) {
      const rows = readDatabase<{ id: string; topics: string | null; tags: string | null; links: string | null }>(
        file,
        "SELECT id, topics, tags, links FROM memories",
      );
      for (const row of rows) {
        const parsed = [
          ...parseLabels(row.topics).map((value) => `topic:${value}`),
          ...parseLabels(row.tags).map((value) => `tag:${value}`),
          ...parseLabels(row.links).map((value) => `link:${value}`),
        ];
        const stored = readDatabase<{ kind: string; value: string }>(
          file,
          "SELECT kind, value FROM memory_labels WHERE memory_id = ?",
          row.id,
        ).map((label) => `${label.kind}:${label.value}`);
        expect(stored.sort()).toEqual([...new Set(parsed)].sort());
      }
      const db = new Database(file);
      try {
        // Throws SQLITE_CORRUPT_VTAB when the index disagrees with the memories table.
        db.prepare(`INSERT INTO memories_fts(memories_fts, rank) VALUES ('integrity-check', 1)`).run();
      } finally {
        db.close();
      }
    }
  }

  it("holds after create, in-place edit, and move for any label text (commas included)", () => {
    fc.assert(
      fc.property(labelsArb, labelsArb, labelsArb, labelsArb, (topics, tags, links, edited) =>
        withEngine((engine) => {
          const { memory } = engine.create({ scope: "project", category: "decision", content: sentence(0), topics, tags, links });
          expectLabelsInSync(engine);
          engine.edit("decision", memory.id, { tags: edited, content: sentence(1) });
          expectLabelsInSync(engine);
          engine.edit("decision", memory.id, { category: "research", confirmNewCategory: true, links: edited });
          expectLabelsInSync(engine);
        }),
      ),
      DB_RUNS,
    );
  });
});

describe("invariant 4: search returns at most `limit` hits and MAX_READ_TOKENS tokens; limit is an integer 1-50", () => {
  it("respects both caps for every valid limit", () => {
    withEngine((engine) => {
      for (let index = 0; index < 55; index += 1) {
        engine.create({ scope: "project", category: "decision", content: `Budget marker row ${index} ${"word ".repeat(75)}` });
      }
      fc.assert(
        fc.property(fc.integer({ min: 1, max: MAX_HITS }), (limit) => {
          const local = engine.search({ query: "budget marker", limit });
          expect(local.hits.length).toBeLessThanOrEqual(limit);
          expect(local.total_tokens).toBeLessThanOrEqual(MAX_READ_TOKENS);
          expect(local.budget).toEqual({ max_hits: limit, max_tokens: MAX_READ_TOKENS });
          expect(engine.prepareSearch({ query: "budget marker", limit }).budget.max_hits).toBe(limit);
        }),
        { numRuns: 30 },
      );
    });
  });

  it("rejects every other limit with INVALID_LIMIT", () => {
    withEngine((engine) => {
      const invalid = fc.oneof(
        fc.double().filter((value) => !(Number.isInteger(value) && value >= 1 && value <= MAX_HITS)),
        fc.integer().filter((value) => value < 1 || value > MAX_HITS),
      );
      fc.assert(
        fc.property(invalid, (limit) => {
          expectEngineError(() => engine.search({ query: "anything", limit }), "INVALID_LIMIT");
          expectEngineError(() => engine.prepareSearch({ query: "anything", limit }), "INVALID_LIMIT");
        }),
      );
    });
  });
});

describe("invariant 5: project-scope and id-based calls on an unbound engine fail with PROJECT_NOT_BOUND", () => {
  it("refuses every project or id-based call and creates no project folder", () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "ce-unbound-"));
    const engine = new Engine({ home });
    try {
      const { memory } = engine.create({ scope: "global", category: "instruction", content: "Global stays usable." });
      const calls: Array<[string, () => unknown]> = [
        ["create", () => engine.create({ scope: "project", category: "decision", content: "Never written." })],
        ["search project", () => engine.search({ query: "usable", filters: { scope: "project" } })],
        ["search both", () => engine.search({ query: "usable" })],
        ["prepareSearch", () => engine.prepareSearch({ query: "usable" })],
        ["prepareSearchDebug", () => engine.prepareSearchDebug({ query: "usable" })],
        ["map", () => engine.map("project")],
        ["listCategoryNames", () => engine.listCategoryNames("project")],
        ["categoryDatabasePath", () => engine.categoryDatabasePath("project", "decision")],
        ["layout", () => engine.layout],
        ["projectMapPath", () => engine.projectMapPath],
        ["get", () => engine.get("instruction", memory.id)],
        ["locateById", () => engine.locateById(memory.id)],
        ["edit", () => engine.edit("instruction", memory.id, { importance: 0.9 })],
        ["promote", () => engine.promote("instruction", memory.id)],
        ["demote", () => engine.demote("instruction", memory.id)],
        ["delete", () => engine.delete("instruction", { line: memory.content })],
      ];
      for (const [, call] of calls) expectEngineError(call, "PROJECT_NOT_BOUND");
      expect(engine.search({ query: "usable", filters: { scope: "global" } }).hits.map((hit) => hit.id)).toEqual([memory.id]);
      expect(readdirSync(home)).not.toContain("projects");
    } finally {
      engine.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("invariant 6: category canonicalization is idempotent; one database file per canonical name", () => {
  it("canonicalizes any string idempotently, also through the display form", () => {
    fc.assert(
      fc.property(fc.string({ unit: "binary" }), (name) => {
        const canonical = canonicalCategory(name);
        expect(canonicalCategory(canonical)).toBe(canonical);
        expect(canonicalCategory(displayCategory(name))).toBe(canonical);
      }),
      { numRuns: 1000 },
    );
  });

  it("stores every spelling of one canonical name in one catalog record and one database file", () => {
    fc.assert(
      fc.property(customCategoryArb, (name) =>
        withEngine((engine) => {
          const spellings = [name, ` ${name} `, name.normalize("NFKD"), name.toLocaleUpperCase("en-US"), canonicalCategory(name)]
            .filter((spelling) => isCategory(spelling) && canonicalCategory(spelling) === canonicalCategory(name));
          spellings.forEach((category, index) =>
            engine.create({ scope: "project", category, confirmNewCategory: true, content: sentence(index) }),
          );
          expect(engine.listCategoryNames("project").project?.categories).toEqual([displayCategory(name)]);
          const files = readdirSync(engine.layout.projectCategoriesDir).filter((file) => file.endsWith(".db"));
          expect(files).toHaveLength(1);
        }),
      ),
      DB_RUNS,
    );
  });
});

describe("timestamps are stored in seconds after a database opens", () => {
  it("repairs any mix of second and millisecond timestamps written by older builds", () => {
    const timestampArb = fc.oneof(
      fc.integer({ min: 0, max: 999_999_999_999 }),
      fc.integer({ min: 1_000_000_000_000, max: 9_999_999_999_999 }),
    );
    const toSeconds = (value: number) => (value >= 1_000_000_000_000 ? Math.floor(value / 1000) : value);
    fc.assert(
      fc.property(fc.array(fc.tuple(timestampArb, timestampArb), { minLength: 1, maxLength: 5 }), (stamps) => {
        const dir = mkdtempSync(path.join(os.tmpdir(), "ce-seconds-"));
        try {
          const file = path.join(dir, "decision.db");
          openCategoryDb(file).close();
          const older = new Database(file);
          const insert = older.prepare(
            `INSERT INTO memories (id, project_id, category, content, created_at, updated_at) VALUES (?, 'p', 'decision', 'Old row.', ?, ?)`,
          );
          stamps.forEach(([created, updated], index) => insert.run(`row-${index}`, created, updated));
          older.pragma("user_version = 0");
          older.close();

          const db = openCategoryDb(file);
          const rows = db.prepare(`SELECT created_at, updated_at FROM memories ORDER BY id`).all();
          db.close();
          expect(rows).toEqual(stamps.map(([created, updated]) => ({ created_at: toSeconds(created), updated_at: toSeconds(updated) })));
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }),
      DB_RUNS,
    );
  });
});

describe("one statement per memory: the length limit is the only content check", () => {
  const wordArb = fc.stringMatching(/^[A-Za-z][a-z]{0,7}$/);
  // Punctuation that a sentence splitter could mistake for a second statement.
  const joinArb = fc.constantFrom(" ", ". ", "? ", "! ", " (e.g. ", ", i.e. ", " vs. ", " etc. ", ' said "no." ', " ... ");
  const contentArb = fc
    .tuple(wordArb, fc.array(fc.tuple(joinArb, wordArb), { maxLength: 30 }))
    .map(([first, rest]) => first + rest.map(([join, word]) => join + word).join(""));

  it("saves and edits any text within the limit unchanged, whatever its punctuation", () => {
    fc.assert(
      fc.property(contentArb, (content) =>
        withEngine((engine) => {
          const { memory } = engine.create({ scope: "project", category: "mistake", content });
          expect(memory.content).toBe(content);
          const other = engine.create({ scope: "project", category: "mistake", content: sentence(0) }).memory;
          expect(engine.edit("mistake", other.id, { content }).content).toBe(content);
        }),
      ),
      DB_RUNS,
    );
  });

  it("refuses a text exactly when it is over the limit, and stores nothing then", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: MAX_MEMORY_TOKENS * 2 }), (words) =>
        withEngine((engine) => {
          const content = Array.from({ length: words }, () => "word").join(" ");
          const create = () => engine.create({ scope: "project", category: "mistake", content });
          if (approxTokens(content) <= MAX_MEMORY_TOKENS) {
            expect(create().memory.content).toBe(content);
            return;
          }
          expectEngineError(create, "TOO_LONG");
          const stored = categoryDatabases(engine).flatMap(({ file }) => readDatabase(file, "SELECT id FROM memories"));
          expect(stored).toEqual([]);
        }),
      ),
      DB_RUNS,
    );
  });
});
