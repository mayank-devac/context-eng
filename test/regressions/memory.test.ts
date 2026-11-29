import Database from "better-sqlite3";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openCategoryDb } from "../../src/memory/db.js";
import { Engine } from "../../src/memory/engine.js";
import { layoutFor, resolveProjectPath } from "../../src/memory/paths.js";
import { expectEngineError, openIsolatedEngine, readDatabase, withEngine } from "../support/engine.js";

describe("search limit", () => {
  it("rejects NaN and fractional limits instead of returning more than 50 hits", () => {
    withEngine((engine) => {
      for (let index = 0; index < 51; index += 1) {
        engine.create({ scope: "project", category: "decision", content: `Limit marker ${index}.` });
      }
      // NaN used to pass Math.min/Math.max, so budgetHits never stopped and all 51 rows came back.
      expectEngineError(() => engine.search({ query: "limit marker", limit: Number.NaN }), "INVALID_LIMIT");
      expectEngineError(() => engine.search({ query: "limit marker", limit: 2.5 }), "INVALID_LIMIT");
      expect(engine.search({ query: "limit marker", limit: 50 }).hits).toHaveLength(50);
    });
  });
});

describe("labels containing commas", () => {
  it("indexes the same labels a memory reports, so filters match right after create", () => {
    withEngine((engine) => {
      const { memory } = engine.create({ scope: "project", category: "decision", content: "Split comma labels.", tags: ["alpha,beta"] });
      expect(memory.tags).toEqual(["alpha", "beta"]);
      const filtered = engine.search({ query: "comma labels", filters: { tags: { values: ["beta"] } } });
      expect(filtered.hits.map((hit) => hit.id)).toEqual([memory.id]);
    });
  });

  it("can still edit a memory whose labels repeat after splitting", () => {
    withEngine((engine) => {
      // "a,b" + "b" used to store the label row "b" twice on edit and fail with a primary key error.
      const { memory } = engine.create({ scope: "project", category: "decision", content: "Repeat labels.", tags: ["a,b", "b"] });
      expect(engine.edit("decision", memory.id, { content: "Repeat labels safely." }).tags).toEqual(["a", "b"]);
    });
  });

  it("migrates a legacy database whose tags repeat after normalization", () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "ce-legacy-tags-"));
    const project = mkdtempSync(path.join(os.tmpdir(), "ce-legacy-tags-project-"));
    const layout = layoutFor(resolveProjectPath(project), home);
    mkdirSync(layout.projectDir, { recursive: true });
    const legacy = new Database(layout.projectDb);
    legacy.exec(`CREATE TABLE memories (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, chat_id TEXT, category TEXT NOT NULL,
      content TEXT NOT NULL, tags TEXT, importance REAL, active INTEGER,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    legacy
      .prepare(`INSERT INTO memories VALUES (?, ?, NULL, 'decision', 'Keep legacy tags.', 'Legacy, legacy', 0.5, 1, 1, 1)`)
      .run("legacy-id", layout.projectKey);
    legacy.close();
    try {
      const engine = new Engine({ home, projectPath: project });
      expect(engine.get("decision", "legacy-id").tags).toEqual(["legacy"]);
      engine.close();
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(project, { recursive: true, force: true });
    }
  });
});

describe("millisecond timestamp repair", () => {
  it("runs once per database instead of on every open", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "ce-repair-once-"));
    try {
      const file = path.join(dir, "decision.db");
      openCategoryDb(file).close();
      const writer = new Database(file);
      writer.prepare(
        `INSERT INTO memories (id, project_id, category, content, created_at, updated_at) VALUES ('late', 'p', 'decision', 'Late row.', 1789322327852, 1789322327852)`,
      ).run();
      writer.close();
      // The repair is a one-time migration recorded in PRAGMA user_version; reopening must not rescan the table.
      openCategoryDb(file).close();
      expect(readDatabase(file, `SELECT created_at FROM memories`)).toEqual([{ created_at: 1789322327852 }]);
      expect(readDatabase(file, `PRAGMA user_version`)).toEqual([{ user_version: 1 }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("map file writes", () => {
  it("ignores a leftover <file>.<pid>.tmp path from an earlier writer", () => {
    const context = openIsolatedEngine();
    try {
      const { layout } = context.engine;
      mkdirSync(`${layout.projectMapMd}.${process.pid}.tmp`);
      context.engine.create({ scope: "project", category: "decision", content: "Write maps through unique temp files." });
      expect(readFileSync(layout.projectMapMd, "utf8")).toContain("Write maps through unique temp files.");
    } finally {
      context.cleanup();
    }
  });

  it("keeps a symlinked map file a symlink and updates its target", () => {
    const context = openIsolatedEngine();
    try {
      const { layout } = context.engine;
      const target = path.join(context.home, "shared-map.md");
      writeFileSync(target, "");
      rmSync(layout.projectMapMd);
      symlinkSync(target, layout.projectMapMd);
      context.engine.create({ scope: "project", category: "decision", content: "Follow symlinked maps." });
      expect(lstatSync(layout.projectMapMd).isSymbolicLink()).toBe(true);
      expect(readFileSync(target, "utf8")).toContain("Follow symlinked maps.");
    } finally {
      context.cleanup();
    }
  });
});
