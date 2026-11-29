import Database from "better-sqlite3";
import { existsSync } from "node:fs";
import path from "node:path";
import { canonicalCategory, displayCategory, isCategory } from "./categories.js";
import {
  categoryRecord, insertRow, nowSeconds, openCategoryDb, registerCategory, toSeconds, writeLabels,
  type CategoryRecord, type Db, type MemoryRow,
} from "./db.js";
import { categoryFileName } from "./paths.js";

const MIGRATION_KEY = "legacy_v1_migrated";
const MIGRATED = "2";

type LegacyRow = Record<string, unknown>;

/**
 * Copies a v1 single-file database into per-category databases, once per catalog; the v1 file stays as a
 * recovery copy. Rows are inserted with OR IGNORE and the catalog is written last, so a failed run is
 * invisible to the engine and the next open simply finishes it. Returns true when rows were copied.
 */
export function migrateLegacy(args: { catalog: Db; categoriesDir: string; legacyFile: string }): boolean {
  const { catalog, categoriesDir, legacyFile } = args;
  const done = catalog.prepare(`SELECT value FROM metadata WHERE key = ?`).get(MIGRATION_KEY) as
    | { value: string }
    | undefined;
  if (done?.value === MIGRATED) return false;
  const rows = existsSync(legacyFile) ? readLegacyRows(legacyFile) : [];
  const targets = new Map<string, { record: CategoryRecord; db: Db }>();
  try {
    for (const raw of rows) {
      const category = String(raw.category);
      const canonical = canonicalCategory(category);
      let target = targets.get(canonical);
      if (!target) {
        const record = categoryRecord(catalog, canonical) ?? {
          canonical,
          display_name: displayCategory(category),
          db_file: categoryFileName(canonical),
          created_at: nowSeconds(),
        };
        target = { record, db: openCategoryDb(path.join(categoriesDir, record.db_file)) };
        targets.set(canonical, target);
      }
      copyRow(target.db, legacyRow(raw, target.record.display_name));
    }
  } finally {
    for (const { db } of targets.values()) db.close();
  }
  catalog.transaction(() => {
    for (const { record } of targets.values()) registerCategory(catalog, record);
    catalog
      .prepare(`INSERT INTO metadata (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
      .run(MIGRATION_KEY, MIGRATED);
  })();
  return targets.size > 0;
}

function readLegacyRows(file: string): LegacyRow[] {
  const legacy = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const table = legacy.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'memories'`).get();
    if (!table) return [];
    const rows = legacy.prepare(`SELECT * FROM memories`).all() as LegacyRow[];
    return rows.filter((raw) => isCategory(String(raw.category ?? "")));
  } finally {
    legacy.close();
  }
}

function copyRow(db: Db, row: MemoryRow): void {
  db.transaction(() => {
    insertRow(db, row, { orIgnore: true });
    writeLabels(db, row);
  })();
  // OR IGNORE also skips rows that break NOT NULL, so check that the row really landed.
  if (!db.prepare(`SELECT 1 FROM memories WHERE id = ?`).get(row.id)) {
    throw new Error(`legacy migration failed to copy memory ${row.id}`);
  }
}

function legacyRow(raw: LegacyRow, category: string): MemoryRow {
  const optional = (value: unknown) => (value === null || value === undefined ? null : String(value));
  return {
    id: String(raw.id),
    project_id: String(raw.project_id),
    chat_id: optional(raw.chat_id),
    category,
    content: String(raw.content),
    subject: null,
    topics: null,
    tags: optional(raw.tags),
    links: null,
    importance: Number(raw.importance ?? 0.5),
    active: Number(raw.active ?? 1),
    created_at: toSeconds(Number(raw.created_at)),
    updated_at: toSeconds(Number(raw.updated_at)),
  };
}
