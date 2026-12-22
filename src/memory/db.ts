import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DB_LOCK_RETRY_MS, DB_LOCK_TIMEOUT_MS } from "../constants/limits.js";
import { STAGING, type Category, type Scope } from "./categories.js";
import { parseLabels } from "./text.js";
import { approxTokens } from "./tokens.js";

export type Db = Database.Database;

/** Older builds stored milliseconds; a seconds timestamp stays below 10^12 until the year 33658. */
const MS_FLOOR = 1_000_000_000_000;
/** Category databases at this PRAGMA user_version have had their millisecond timestamps repaired. */
const SECONDS_VERSION = 1;

export function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export function toSeconds(timestamp: number): number {
  return timestamp >= MS_FLOOR ? Math.floor(timestamp / 1000) : timestamp;
}

export interface MemoryRow {
  id: string;
  project_id: string;
  chat_id: string | null;
  category: string;
  content: string;
  subject: string | null;
  topics: string | null;
  tags: string | null;
  links: string | null;
  importance: number;
  active: number;
  created_at: number;
  updated_at: number;
}

export interface CategoryRecord {
  canonical: string;
  display_name: string;
  db_file: string;
  created_at: number;
}

export interface Memory {
  id: string;
  scope: Scope;
  category: Category;
  content: string;
  subject?: string;
  topics: string[];
  tags: string[];
  links: string[];
  importance: number;
  staging: boolean;
  active: boolean;
  tokens: number;
  created_at: number;
  updated_at: number;
}

const CATEGORY_SCHEMA = `
CREATE TABLE IF NOT EXISTS memories (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    chat_id TEXT,
    category TEXT NOT NULL,
    content TEXT NOT NULL,
    subject TEXT,
    topics TEXT,
    tags TEXT,
    links TEXT,
    importance REAL DEFAULT 0.5,
    active INTEGER DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS memories_chat_idx ON memories(chat_id, active);
CREATE INDEX IF NOT EXISTS memories_subject_idx ON memories(subject);
CREATE INDEX IF NOT EXISTS memories_importance_idx ON memories(importance);
CREATE INDEX IF NOT EXISTS memories_created_idx ON memories(created_at);
CREATE INDEX IF NOT EXISTS memories_updated_idx ON memories(updated_at);

CREATE TABLE IF NOT EXISTS memory_labels (
    memory_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('topic', 'tag', 'link')),
    value TEXT NOT NULL,
    PRIMARY KEY(memory_id, kind, value),
    FOREIGN KEY(memory_id) REFERENCES memories(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS memory_labels_lookup_idx ON memory_labels(kind, value, memory_id);

CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
    content,
    subject,
    topics,
    tags,
    links,
    content='memories',
    content_rowid='rowid',
    tokenize='porter unicode61'
);

CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
  INSERT INTO memories_fts(rowid, content, subject, topics, tags, links)
  VALUES (new.rowid, new.content, new.subject, new.topics, new.tags, new.links);
END;

CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, content, subject, topics, tags, links)
  VALUES ('delete', old.rowid, old.content, old.subject, old.topics, old.tags, old.links);
END;

CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, content, subject, topics, tags, links)
  VALUES ('delete', old.rowid, old.content, old.subject, old.topics, old.tags, old.links);
  INSERT INTO memories_fts(rowid, content, subject, topics, tags, links)
  VALUES (new.rowid, new.content, new.subject, new.topics, new.tags, new.links);
END;
`;

const CATALOG_SCHEMA = `
CREATE TABLE IF NOT EXISTS categories (
    canonical TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    db_file TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS metadata (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
`;

const COLUMNS = [
  "id", "project_id", "chat_id", "category", "content", "subject", "topics", "tags", "links",
  "importance", "active", "created_at", "updated_at",
] as const;
const LABEL_COLUMNS = [["topic", "topics"], ["tag", "tags"], ["link", "links"]] as const;

function open(file: string, schema: string): Db {
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file, { timeout: DB_LOCK_TIMEOUT_MS });
  useWal(db);
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  db.exec(schema);
  return db;
}

/**
 * Switches a new database to WAL. SQLite's own lock timeout does not cover this switch: it fails at
 * once while another process creates the same file (two apps starting together), so wait here.
 */
function useWal(db: Db): void {
  const deadline = Date.now() + DB_LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      db.pragma("journal_mode = WAL");
      return;
    } catch (error) {
      const locked = error instanceof Database.SqliteError && error.code.startsWith("SQLITE_BUSY");
      if (!locked || Date.now() >= deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, DB_LOCK_RETRY_MS);
    }
  }
}

export function openCategoryDb(file: string): Db {
  const db = open(file, CATEGORY_SCHEMA);
  if ((db.pragma("user_version", { simple: true }) as number) < SECONDS_VERSION) {
    db.function("to_seconds", { deterministic: true }, (value) => toSeconds(Number(value)));
    db.transaction(() => {
      db.prepare(
        `UPDATE memories SET created_at = to_seconds(created_at), updated_at = to_seconds(updated_at)
         WHERE created_at >= ? OR updated_at >= ?`,
      ).run(MS_FLOOR, MS_FLOOR);
      db.pragma(`user_version = ${SECONDS_VERSION}`);
    })();
  }
  return db;
}

export function openCatalog(file: string): Db {
  return open(file, CATALOG_SCHEMA);
}

export function listCategories(catalog: Db): CategoryRecord[] {
  return catalog
    .prepare(`SELECT canonical, display_name, db_file, created_at FROM categories ORDER BY display_name`)
    .all() as CategoryRecord[];
}

export function categoryRecord(catalog: Db, canonical: string): CategoryRecord | undefined {
  return catalog
    .prepare(`SELECT canonical, display_name, db_file, created_at FROM categories WHERE canonical = ?`)
    .get(canonical) as CategoryRecord | undefined;
}

/** Inserts unless the name is already registered; returns whichever record the catalog holds. */
export function registerCategory(catalog: Db, record: CategoryRecord): CategoryRecord {
  catalog
    .prepare(
      `INSERT OR IGNORE INTO categories (canonical, display_name, db_file, created_at)
       VALUES (@canonical, @display_name, @db_file, @created_at)`,
    )
    .run(record);
  return categoryRecord(catalog, record.canonical) ?? record;
}

/** `schema` is "main" or the name of an ATTACHed category database. */
export function insertRow(db: Db, row: MemoryRow, { schema = "main", orIgnore = false } = {}): void {
  db.prepare(
    `INSERT ${orIgnore ? "OR IGNORE " : ""}INTO ${schema}.memories (${COLUMNS.join(", ")})
     VALUES (${COLUMNS.map((column) => `@${column}`).join(", ")})`,
  ).run(row);
}

export function updateRow(db: Db, row: MemoryRow): void {
  db.prepare(
    `UPDATE memories SET content = @content, category = @category, subject = @subject,
      topics = @topics, tags = @tags, links = @links, importance = @importance,
      chat_id = @chat_id, updated_at = @updated_at WHERE id = @id`,
  ).run(row);
}

/** Rebuilds a memory's label rows from its label columns, so the two can never disagree. */
export function writeLabels(db: Db, row: MemoryRow, schema = "main"): void {
  db.prepare(`DELETE FROM ${schema}.memory_labels WHERE memory_id = ?`).run(row.id);
  const insert = db.prepare(`INSERT INTO ${schema}.memory_labels (memory_id, kind, value) VALUES (?, ?, ?)`);
  for (const [kind, column] of LABEL_COLUMNS) {
    for (const value of parseLabels(row[column])) insert.run(row.id, kind, value);
  }
}

export function toMemory(row: MemoryRow, scope: Scope): Memory {
  const memory: Memory = {
    id: row.id,
    scope,
    category: row.category,
    content: row.content,
    topics: parseLabels(row.topics),
    tags: parseLabels(row.tags),
    links: parseLabels(row.links),
    importance: row.importance,
    staging: row.chat_id === STAGING,
    active: row.active === 1,
    tokens: approxTokens(row.content),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  if (row.subject) memory.subject = row.subject;
  return memory;
}
