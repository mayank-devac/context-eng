import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect } from "vitest";
import type { Scope } from "../../src/memory/categories.js";
import { Engine, EngineError, type EngineErrorCode } from "../../src/memory/engine.js";

export function openIsolatedEngine(): {
  engine: Engine;
  home: string;
  project: string;
  cleanup: () => void;
} {
  const home = mkdtempSync(path.join(os.tmpdir(), "ce-"));
  const project = mkdtempSync(path.join(os.tmpdir(), "ce-"));
  const engine = new Engine({ home, projectPath: project });
  return {
    engine,
    home,
    project,
    cleanup() {
      engine.close();
      rmSync(home, { recursive: true, force: true });
      rmSync(project, { recursive: true, force: true });
    },
  };
}

/** Runs `body` with a fresh bound engine and always removes its folders. */
export function withEngine<T>(body: (engine: Engine) => T): T {
  const context = openIsolatedEngine();
  try {
    return body(context.engine);
  } finally {
    context.cleanup();
  }
}

export function expectEngineError(fn: () => unknown, code: EngineErrorCode): void {
  let thrown: unknown;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(EngineError);
  expect((thrown as EngineError).code).toBe(code);
}

export interface CategoryDatabase {
  scope: Scope;
  category: string;
  file: string;
}

/** Every category database the engine can see, global first. */
export function categoryDatabases(engine: Engine): CategoryDatabase[] {
  const names = engine.listCategoryNames();
  const scoped = (scope: Scope, categories: readonly string[] = []) =>
    categories.map((category) => ({ scope, category, file: engine.categoryDatabasePath(scope, category) }));
  return [...scoped("global", names.global), ...scoped("project", names.project?.categories)];
}

/** Reads a database through its own read-only connection, as an outside observer would. */
export function readDatabase<T>(file: string, sql: string, ...params: unknown[]): T[] {
  const db = new Database(file, { readonly: true });
  try {
    return db.prepare(sql).all(...params) as T[];
  } finally {
    db.close();
  }
}
