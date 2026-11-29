import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { isDirectory } from "../lib/fs.js";
import path from "node:path";
import {
  AUTO_PROMOTE, MAX_FILTER_VALUE_LENGTH, MAX_FILTER_VALUES, MAX_TOKENS, STAGING, canonicalCategory, displayCategory,
  isCategory, nearestCategory, type Category, type Scope, type ScopeOwner,
} from "./categories.js";
import {
  categoryRecord, insertRow, listCategories, nowSeconds, openCatalog, openCategoryDb, registerCategory, toMemory,
  updateRow, writeLabels, type CategoryRecord, type Db, type Memory, type MemoryRow,
} from "./db.js";
import { buildIndex, writeMapFiles, type MapIndex } from "./map.js";
import { migrateLegacy } from "./migrate.js";
import {
  categoryFileName, contextHome, globalLayoutFor, layoutFor, resolveProjectPath, type GlobalLayout, type Layout,
} from "./paths.js";
import {
  EngineError, normalizeSearch, selectCandidates, type SearchDebugSnapshot, type SearchInput, type SearchResult,
} from "./search.js";
import { hasMultipleSentences, normalizeLabel, normalizeLabels } from "./text.js";
import { approxTokens } from "./tokens.js";

export { EngineError } from "./search.js";
export type { EngineErrorCode, SearchHit, SearchInput, SearchResult } from "./search.js";

export interface CreateInput {
  scope: Scope;
  category: Category;
  confirmNewCategory?: boolean | undefined;
  content: string;
  subject?: string | undefined;
  topics?: string[] | undefined;
  tags?: string[] | undefined;
  links?: string[] | undefined;
  importance?: number | undefined;
}

export interface CreateResult {
  memory: Memory;
  promoted: boolean;
  projectPath?: string;
  projectKey?: string;
}

export interface BindResult {
  projectPath: string;
  projectKey: string;
  created: boolean;
  maps: { global: string; project: string };
}

export interface CategoryListResult {
  global?: string[];
  project?: { projectPath: string; categories: string[] };
}

export interface MemoryMapResult {
  global: MapIndex;
  project?: MapIndex;
}

/** Fields left undefined keep their value; `subject: null` clears it. */
export interface EditInput {
  content?: string | undefined;
  category?: Category | undefined;
  confirmNewCategory?: boolean | undefined;
  subject?: string | null | undefined;
  topics?: string[] | undefined;
  tags?: string[] | undefined;
  links?: string[] | undefined;
  importance?: number | undefined;
}

/** A memory named by id, by its exact text, or both (then both must name the same memory). */
export type MemorySelector = string | { id?: string | undefined; line?: string | undefined };

export interface EngineOptions {
  /** Binds this project at open. Without it the engine starts unbound: global memory only, until bind(). */
  projectPath?: string;
  home?: string;
  /** false skips rewriting the map files at open (read-only recall). Mutations always rewrite them. */
  refreshMaps?: boolean;
}

const UNBOUND = "pass projectPath or call memory_bind before using project memory";
const UNBOUND_BY_ID = "call memory_bind before using id-based memory tools";
const LABEL_FIELDS = ["topics", "tags", "links"] as const;

/** One scope's catalog and its open category databases. */
type Store = ScopeOwner & {
  catalog: Db;
  categoriesDir: string;
  maps: { md: string; json: string };
  /** Open category databases by canonical name. */
  dbs: Map<string, Db>;
};

/** Unbound engines serve global memory only; project scope and id lookups fail with PROJECT_NOT_BOUND. */
type Binding = { kind: "unbound" } | { kind: "bound"; layout: Layout; store: Store };

interface Source {
  store: Store;
  record: CategoryRecord;
  db: Db;
}

interface Located extends Source {
  row: MemoryRow;
}

export class Engine {
  private readonly globalLayout: GlobalLayout;
  private readonly global: Store;
  private binding: Binding = { kind: "unbound" };

  constructor(opts: EngineOptions = {}) {
    const g = globalLayoutFor(opts.home ?? contextHome());
    this.globalLayout = g;
    const opened = openStore({ scope: "global" }, g.globalCatalogDb, g.globalCategoriesDir, g.globalDb, {
      md: g.globalMapMd,
      json: g.globalMapJson,
    });
    this.global = opened.store;
    try {
      const migratedProject = opts.projectPath !== undefined &&
        this.openProject(layoutFor(resolveProjectPath(opts.projectPath), g.home));
      if (opts.refreshMaps !== false || opened.migrated || migratedProject) this.refreshMaps();
    } catch (error) {
      this.close();
      throw error;
    }
  }

  get layout(): Layout {
    return this.bound("call memory_bind before reading the project layout").layout;
  }

  get projectPath(): string | undefined {
    return this.binding.kind === "bound" ? this.binding.layout.projectPath : undefined;
  }

  get globalMapPath(): string {
    return this.globalLayout.globalMapMd;
  }

  get projectMapPath(): string {
    return this.bound("project map path requires memory_bind or projectPath").layout.projectMapMd;
  }

  close(): void {
    for (const store of this.stores()) closeStore(store);
  }

  bind(projectPath: string): BindResult {
    const resolved = resolveProjectPath(projectPath);
    if (!isDirectory(resolved)) {
      throw new EngineError("INVALID_PROJECT_PATH", `project path must be an existing directory: ${resolved}`);
    }
    const layout = layoutFor(resolved, this.globalLayout.home);
    const created = !existsSync(layout.projectCatalogDb);
    if (this.binding.kind === "unbound" || this.binding.layout.projectKey !== layout.projectKey) {
      if (this.binding.kind === "bound") {
        closeStore(this.binding.store);
        this.binding = { kind: "unbound" };
      }
      this.openProject(layout);
      this.refreshMaps([this.bound().store]);
    }
    return {
      projectPath: layout.projectPath,
      projectKey: layout.projectKey,
      created,
      maps: { global: this.globalLayout.globalMapMd, project: layout.projectMapMd },
    };
  }

  create(input: CreateInput): CreateResult {
    const { store, record, db } = this.ensureCategory(input.scope, input.category, input.confirmNewCategory === true);
    const promoted = AUTO_PROMOTE.has(record.canonical);
    const now = nowSeconds();
    const row: MemoryRow = {
      id: randomUUID(),
      project_id: store.scope === "global" ? "global" : store.projectKey,
      chat_id: promoted ? null : STAGING,
      category: record.display_name,
      content: normalizeContent(input.content),
      importance: checkImportance(input.importance ?? 0.5),
      subject: storedSubject(input.subject),
      topics: storedLabels("topics", input.topics),
      tags: storedLabels("tags", input.tags),
      links: storedLabels("links", input.links),
      active: 1,
      created_at: now,
      updated_at: now,
    };
    db.transaction(() => {
      insertRow(db, row);
      writeLabels(db, row);
    })();
    this.refreshMaps([store]);
    const { binding } = this;
    return {
      memory: toMemory(row, store.scope),
      promoted,
      ...(binding.kind === "bound"
        ? { projectPath: binding.layout.projectPath, projectKey: binding.layout.projectKey }
        : {}),
    };
  }

  edit(currentCategory: Category | undefined, id: string, patch: EditInput): Memory {
    const from = this.locate(currentCategory, id);
    const to = patch.category === undefined
      ? from
      : this.ensureCategory(from.store.scope, patch.category, patch.confirmNewCategory === true);
    const next: MemoryRow = { ...from.row };
    if (patch.content !== undefined) next.content = normalizeContent(patch.content);
    if (patch.subject !== undefined) next.subject = storedSubject(patch.subject);
    for (const field of LABEL_FIELDS) {
      const values = patch[field];
      if (values !== undefined) next[field] = storedLabels(field, values);
    }
    if (patch.importance !== undefined) next.importance = checkImportance(patch.importance);
    next.category = to.record.display_name;
    next.updated_at = nowSeconds();
    if (to.record.canonical === from.record.canonical) {
      from.db.transaction(() => {
        updateRow(from.db, next);
        writeLabels(from.db, next);
      })();
    } else {
      next.chat_id = AUTO_PROMOTE.has(to.record.canonical) ? null : STAGING;
      moveRow(from, to, next);
    }
    this.refreshMaps([from.store]);
    return toMemory(next, from.store.scope);
  }

  /** Omit `category` to look in every category database of both scopes. */
  get(category: Category | undefined, id: string): Memory {
    const { store, row } = this.locate(category, id);
    return toMemory(row, store.scope);
  }

  /** Finds a memory by id alone; ids are unique across every category database. */
  locateById(id: string): Memory {
    return this.get(undefined, id);
  }

  promote(category: Category | undefined, target: MemorySelector): Memory {
    return this.setStaging(this.locate(category, target), false);
  }

  demote(category: Category | undefined, target: MemorySelector): Memory {
    return this.setStaging(this.locate(category, target), true);
  }

  delete(category: Category | undefined, target: MemorySelector): { id: string; deleted: true } {
    const { db, row, store } = this.locate(category, target);
    if (row.chat_id !== STAGING) {
      throw new EngineError("NOT_STAGING", `memory ${row.id} is promoted; use memory_demote first`);
    }
    db.prepare(`DELETE FROM memories WHERE id = ?`).run(row.id);
    this.refreshMaps([store]);
    return { id: row.id, deleted: true };
  }

  /** Candidates for Jev: every eligible row for small notebooks, bounded signals plus fill for large ones. */
  prepareSearch(input: SearchInput): SearchResult {
    return this.prepareSearchDebug(input).result;
  }

  /** Raw selection data for diagnostics; formatting and relevance decisions stay outside Engine. */
  prepareSearchDebug(input: SearchInput): SearchDebugSnapshot {
    return this.runSearch(input, true);
  }

  /** Complete local fallback: lexical and exact-label candidates plus final sorting and read budget. */
  search(input: SearchInput): SearchResult {
    return this.runSearch(input, false).result;
  }

  map(): MemoryMapResult;
  map(scope: "global"): { global: MapIndex };
  map(scope: "project"): { project: MapIndex };
  map(scope?: Scope): Partial<MemoryMapResult>;
  map(scope?: Scope): Partial<MemoryMapResult> {
    return Object.fromEntries(this.stores(scope).map((store) => [store.scope, this.index(store)]));
  }

  /** Omit `scope` for global plus, when bound, project categories. */
  listCategoryNames(scope?: Scope): CategoryListResult {
    const result: CategoryListResult = {};
    for (const store of this.stores(scope)) {
      const categories = listCategories(store.catalog).map((record) => record.display_name);
      if (store.scope === "global") result.global = categories;
      else result.project = { projectPath: store.projectPath, categories };
    }
    return result;
  }

  categoryDatabasePath(scope: Scope, category: Category): string {
    // sources() throws INVALID_CATEGORY for an unknown name, so exactly one source comes back.
    return this.sources([scope], [checkCategory(category)], UNBOUND)[0]!.db.name;
  }

  private runSearch(input: SearchInput, forJev: boolean): SearchDebugSnapshot {
    const search = normalizeSearch(input);
    const sources = this.sources(search.scopes, search.categories, UNBOUND);
    return selectCandidates(search, sources.map(({ store, db }) => ({ db, scope: store.scope })), forJev);
  }

  /** Returns whether a legacy database was migrated. */
  private openProject(layout: Layout): boolean {
    const owner = { scope: "project" as const, projectKey: layout.projectKey, projectPath: layout.projectPath };
    const { store, migrated } = openStore(owner, layout.projectCatalogDb, layout.projectCategoriesDir, layout.projectDb, {
      md: layout.projectMapMd,
      json: layout.projectMapJson,
    });
    this.binding = { kind: "bound", layout, store };
    return migrated;
  }

  private bound(message = UNBOUND): Extract<Binding, { kind: "bound" }> {
    if (this.binding.kind === "unbound") throw new EngineError("PROJECT_NOT_BOUND", message);
    return this.binding;
  }

  private storeFor(scope: Scope, unbound = UNBOUND): Store {
    if (scope === "global") return this.global;
    if (scope === "project") return this.bound(unbound).store;
    throw new EngineError("INVALID_SCOPE", "scope must be one of: global, project");
  }

  /** The named scope, or every scope this engine can read: global, plus the project when bound. */
  private stores(scope?: Scope): Store[] {
    if (scope !== undefined) return [this.storeFor(scope)];
    return this.binding.kind === "bound" ? [this.global, this.binding.store] : [this.global];
  }

  private index(store: Store): MapIndex {
    return buildIndex(listCategories(store.catalog).map((record) => openSource(store, record)), store);
  }

  /** Rewrites the map files of `stores`: after a change, only the scope it touched. */
  private refreshMaps(stores: readonly Store[] = this.stores()): void {
    for (const store of stores) writeMapFiles(this.index(store), store.maps.md, store.maps.json);
  }

  /**
   * Category databases to read: every category of each scope, or for named categories each scope that has
   * it (category by category). A named category missing from every scope is INVALID_CATEGORY.
   */
  private sources(scopes: readonly Scope[], canonicals: readonly string[] | undefined, unbound: string): Source[] {
    const stores = scopes.map((scope) => this.storeFor(scope, unbound));
    if (canonicals === undefined) {
      return stores.flatMap((store) => listCategories(store.catalog).map((record) => openSource(store, record)));
    }
    return canonicals.flatMap((canonical) => {
      const found = stores.flatMap((store) => {
        const record = categoryRecord(store.catalog, canonical);
        return record ? [openSource(store, record)] : [];
      });
      if (found.length === 0) throw new EngineError("INVALID_CATEGORY", `unknown category: ${canonical}`);
      return found;
    });
  }

  private ensureCategory(scope: Scope, category: Category, confirmNewCategory: boolean): Source {
    const canonical = checkCategory(category);
    const store = this.storeFor(scope);
    const existing = categoryRecord(store.catalog, canonical);
    if (existing) return openSource(store, existing);
    const requested = displayCategory(category);
    const near = confirmNewCategory
      ? undefined
      : nearestCategory(requested, listCategories(store.catalog).map((record) => record.display_name));
    if (near !== undefined) {
      throw new EngineError(
        "NEAR_CATEGORY",
        `"${requested}" is too close to existing category "${near}". Use category "${near}". No memory was written.`,
        { requested, existing: near },
      );
    }
    const record = { canonical, display_name: requested, db_file: categoryFileName(canonical), created_at: nowSeconds() };
    // Open (and so create) the database before the catalog points at it.
    const { db } = openSource(store, record);
    return { store, record: registerCategory(store.catalog, record), db };
  }

  /** Project before global, matching search precedence. */
  private locate(category: Category | undefined, target: MemorySelector): Located {
    const selector: { id?: string | undefined; line?: string | undefined } =
      typeof target === "string" ? { id: target } : target;
    const id = selector.id?.trim() ?? "";
    const line = selector.line?.trim() ?? "";
    if (id === "" && line === "") throw new EngineError("INVALID_FILTER", "pass id or line");
    const canonical = category === undefined ? undefined : [checkCategory(category)];
    const sources = this.sources(["project", "global"], canonical, UNBOUND_BY_ID);
    const where = category === undefined ? "" : ` in category ${displayCategory(category)}`;
    const rowsWith = (column: "id" | "content", value: string): Located[] => sources.flatMap((source) =>
      (source.db.prepare(`SELECT * FROM memories WHERE ${column} = ?`).all(value) as MemoryRow[])
        .map((row) => ({ ...source, row })));

    const byId = id === "" ? undefined : rowsWith("id", id)[0];
    if (id !== "" && byId === undefined) throw new EngineError("NOT_FOUND", `memory ${id} not found${where}`);
    const byLine = line === "" ? [] : rowsWith("content", line);
    if (byLine.length > 1) {
      throw new EngineError("AMBIGUOUS_LINE", `line matches ${byLine.length} memories${where}; pass id`);
    }
    if (byId !== undefined && line !== "" && byLine[0]?.row.id !== byId.row.id) {
      throw new EngineError("LINE_ID_MISMATCH", `line does not match id ${byId.row.id}`);
    }
    const located = byId ?? byLine[0];
    if (located === undefined) throw new EngineError("NOT_FOUND", `memory not found${where}`);
    return located;
  }

  private setStaging({ db, store, row }: Located, staging: boolean): Memory {
    const next = { ...row, chat_id: staging ? STAGING : null, updated_at: nowSeconds() };
    updateRow(db, next);
    this.refreshMaps([store]);
    return toMemory(next, store.scope);
  }
}

function openStore(
  owner: ScopeOwner,
  catalogFile: string,
  categoriesDir: string,
  legacyFile: string,
  maps: Store["maps"],
): { store: Store; migrated: boolean } {
  const catalog = openCatalog(catalogFile);
  try {
    const migrated = migrateLegacy({ catalog, categoriesDir, legacyFile });
    return { store: { ...owner, catalog, categoriesDir, maps, dbs: new Map() }, migrated };
  } catch (error) {
    catalog.close();
    throw error;
  }
}

function closeStore(store: Store): void {
  for (const db of store.dbs.values()) db.close();
  store.dbs.clear();
  store.catalog.close();
}

function openSource(store: Store, record: CategoryRecord): Source {
  let db = store.dbs.get(record.canonical);
  if (db === undefined) {
    db = openCategoryDb(path.join(store.categoriesDir, record.db_file));
    store.dbs.set(record.canonical, db);
  }
  return { store, record, db };
}

/** Moves a row between two category databases of one scope in a single transaction. */
function moveRow(from: Located, to: Source, next: MemoryRow): void {
  from.db.prepare(`ATTACH DATABASE ? AS destination`).run(to.db.name);
  try {
    from.db.transaction(() => {
      insertRow(from.db, next, { schema: "destination" });
      writeLabels(from.db, next, "destination");
      const deleted = from.db.prepare(`DELETE FROM main.memories WHERE id = ?`).run(next.id);
      if (deleted.changes !== 1) throw new Error(`source memory ${next.id} disappeared during move`);
    }).immediate();
  } finally {
    from.db.exec("DETACH DATABASE destination");
  }
}

function checkCategory(category: Category): string {
  if (!isCategory(category)) throw new EngineError("INVALID_CATEGORY", "category must be 1 to 64 characters");
  return canonicalCategory(category);
}

function normalizeContent(raw: string): string {
  const content = (raw ?? "").replace(/\s+/g, " ").trim();
  if (content.length === 0) throw new EngineError("EMPTY_CONTENT", "content is empty");
  if (hasMultipleSentences(content)) {
    throw new EngineError("NOT_ONE_SENTENCE", "content must be one sentence / one claim");
  }
  const tokens = approxTokens(content);
  if (tokens > MAX_TOKENS) {
    throw new EngineError("TOO_LONG", `content is ~${tokens} tokens; hard cap is ${MAX_TOKENS}`);
  }
  return content;
}

// Stored fields are checked here as well as in the MCP schema: library callers write rows directly.
function checkImportance(value: number): number {
  if (typeof value !== "number" || !(value >= 0 && value <= 1)) {
    throw new EngineError("INVALID_IMPORTANCE", "importance must be a number between 0 and 1");
  }
  return value;
}

function storedSubject(value: string | null | undefined): string | null {
  const subject = normalizeLabel(value ?? "");
  if (subject.length > MAX_FILTER_VALUE_LENGTH) {
    throw new EngineError("INVALID_FILTER", `subject must be at most ${MAX_FILTER_VALUE_LENGTH} characters`);
  }
  return subject || null;
}

function storedLabels(field: (typeof LABEL_FIELDS)[number], values: readonly string[] | undefined): string | null {
  const labels = normalizeLabels(values);
  if (labels.length > MAX_FILTER_VALUES) {
    throw new EngineError("INVALID_FILTER", `${field} accepts at most ${MAX_FILTER_VALUES} values`);
  }
  if (labels.some((label) => label.length > MAX_FILTER_VALUE_LENGTH)) {
    throw new EngineError("INVALID_FILTER", `${field} values must be at most ${MAX_FILTER_VALUE_LENGTH} characters`);
  }
  return labels.length > 0 ? labels.join(",") : null;
}
