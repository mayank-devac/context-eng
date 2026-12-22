import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { parseJsonObject } from "../lib/json-config.js";
import { packageRoot } from "../lib/package-root.js";
import {
  MAX_CATEGORY_LENGTH,
  MAX_FILTER_VALUE_LENGTH,
  MAX_FILTER_VALUES,
  MAX_HITS,
  MAX_SEARCH_CATEGORIES,
  MAX_TOKENS,
  STATEMENT_CHECK_TOKENS,
  type Category,
  type Scope,
  type ScopeChoice,
} from "../memory/categories.js";
import { EngineError, type Engine, type MemoryMapResult, type MemorySelector } from "../memory/engine.js";
import { renderMemoryContext, retrieveMemories } from "../retrieval/retrieval.js";
import { requireOneStatement, type StatementCheck } from "../retrieval/statement.js";
import type { RelevanceEvaluator, StatementJudge } from "../retrieval/typesafe.js";
import { ProjectBinder, type BinderOptions } from "./project-binder.js";

const CategorySchema = z.string().min(1).max(MAX_CATEGORY_LENGTH);
const SubjectSchema = z.string().max(MAX_FILTER_VALUE_LENGTH);
const ImportanceSchema = z.number().min(0).max(1);
const LabelArraySchema = z.array(z.string().min(1).max(MAX_FILTER_VALUE_LENGTH)).max(MAX_FILTER_VALUES);
const LABELS_SHAPE = {
  topics: LabelArraySchema.optional(),
  tags: LabelArraySchema.optional(),
  links: LabelArraySchema.optional(),
};
const ListFilterSchema = z.object({
  values: LabelArraySchema,
  match: z.enum(["any", "all"]).optional(),
});
const HintArraySchema = LabelArraySchema.min(1);
const SearchHintsSchema = z.object({
  topics: HintArraySchema.optional(),
  tags: HintArraySchema.optional(),
  links: HintArraySchema.optional(),
  categories: z.array(CategorySchema).min(1).max(MAX_SEARCH_CATEGORIES).optional(),
}).strict();

const ProjectPathSchema = z
  .string()
  .optional()
  .describe(
    "Project folder, absolute or `.`. Optional: the server finds the project from the client's workspace root or its git repository. Pass it to choose another project, or when a call returns PROJECT_NOT_BOUND.",
  );
const ConfirmNewCategorySchema = z
  .boolean()
  .optional()
  .describe("Set true only when retrying after NEAR_CATEGORY, to create the new category anyway.");
const ONE_STATEMENT = `One statement, at most about ${MAX_TOKENS} tokens (600 words). Its reason or an example may follow. If two parts could change separately, save two memories. Over ${STATEMENT_CHECK_TOKENS} tokens, a model may check this and refuse with NOT_ONE_STATEMENT.`;

/** Names one memory for promote, demote and delete. */
const TARGET_SHAPE = {
  category: CategorySchema.optional().describe("Category holding the memory. Optional."),
  id: z.string().optional().describe("Memory id from memory_map. Optional when line is set."),
  line: z.string().optional().describe("Exact memory text from memory_map. Optional when id is set."),
};

interface StagingTool {
  name: "memory_promote" | "memory_demote" | "memory_delete";
  title: string;
  description: string;
  run: (engine: Engine, category: Category | undefined, target: MemorySelector) => unknown;
}

const NAME_IT = " Name it by id, exact line text, or both. Returns the memory as JSON.";
const STAGING_TOOLS: readonly StagingTool[] = [
  {
    name: "memory_promote",
    title: "Promote a memory",
    description: `Make a staging memory searchable.${NAME_IT}`,
    run: (engine, category, target) => engine.promote(category, target),
  },
  {
    name: "memory_demote",
    title: "Demote a memory",
    description: `Move a searchable memory back to staging.${NAME_IT}`,
    run: (engine, category, target) => engine.demote(category, target),
  },
  {
    name: "memory_delete",
    title: "Delete a staging memory",
    description: `Delete a staging memory; demote a searchable one first.${NAME_IT}`,
    run: (engine, category, target) => engine.delete(category, target),
  },
];

/** Tools whose NEAR_CATEGORY error can be fixed by retrying with confirmNewCategory. */
type RetryTool = "memory_create" | "memory_edit";

function reply(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function failure(text: string) {
  return { isError: true as const, ...reply(text) };
}

/** Every tool but memory_search: the result as JSON, or an engine error as `{ error, message }`. */
async function jsonReply(run: () => Promise<unknown>, retryTool?: RetryTool) {
  try {
    return reply(JSON.stringify(await run(), null, 2));
  } catch (err) {
    if (!(err instanceof EngineError)) throw err;
    return failure(JSON.stringify({ error: err.code, message: errorText(err, retryTool) }));
  }
}

/** memory_search answers in plain text, errors included. */
async function textReply(run: () => Promise<string>) {
  try {
    return reply(await run());
  } catch (err) {
    if (!(err instanceof EngineError)) throw err;
    return failure(err.code === "PROJECT_NOT_BOUND" ? `${err.code}: ${err.message}` : err.message);
  }
}

function errorText(err: EngineError, retryTool: RetryTool | undefined): string {
  if (err.code !== "NEAR_CATEGORY" || retryTool === undefined || err.near === undefined) return err.message;
  const { requested, existing } = err.near;
  return `"${requested}" is too close to existing category "${existing}". Use category "${existing}", or retry ${retryTool} with confirmNewCategory: true to create "${requested}". No memory was written.`;
}

/** memory_create's scope: as sent, else the bound project. Never a silent fall back to global. */
function createScope(engine: Engine, scope: Scope | undefined): Scope {
  if (scope !== undefined) return scope;
  if (engine.projectPath !== undefined) return "project";
  throw new EngineError(
    "PROJECT_NOT_BOUND",
    'no project is bound: pass scope: "global" to save global memory, or pass projectPath',
  );
}

/** JSON drops the undefined map paths, so `maps` lists only the scopes returned. */
function mapWithPaths(engine: Engine, scope: ScopeChoice) {
  const index: Partial<MemoryMapResult> = engine.map(scope === "both" ? undefined : scope);
  return {
    ...index,
    maps: {
      global: index.global === undefined ? undefined : engine.globalMapPath,
      project: index.project === undefined ? undefined : engine.projectMapPath,
    },
  };
}

/** Read from package.json so a release bump cannot leave the MCP handshake behind (invariant 11). */
function packageVersion(): string {
  const manifest = parseJsonObject(readFileSync(path.join(packageRoot(), "package.json"), "utf8"), "package.json");
  if (typeof manifest.version !== "string") throw new Error("package.json has no version string");
  return manifest.version;
}

export type ServerOptions = Partial<BinderOptions> & {
  /** Whether Jev checks that a long new text is one statement. Default on. */
  statementCheck?: StatementCheck;
};

/**
 * The evaluator may still be loading: reading the TypeSafe key can wait on the OS keychain (macOS may
 * prompt), so the server answers the handshake first; only memory_search and the check of a long text wait for the key.
 */
export type Jev = RelevanceEvaluator & StatementJudge;
type PendingEvaluator = Jev | Promise<Jev>;

export function createServer(engine: Engine, evaluator: PendingEvaluator, options: ServerOptions = {}): McpServer {
  const server = new McpServer({ name: "context-eng", version: packageVersion() });
  const binder = new ProjectBinder(engine, server.server, {
    cwd: options.cwd ?? process.cwd(),
    home: options.home ?? os.homedir(),
    log: options.log ?? ((line) => process.stderr.write(`${line}\n`)),
  });

  /** Runs a synchronous write after the check. The project must not change while Jev answers. */
  const writeChecked = async <T>(content: string | undefined, write: () => T): Promise<T> => {
    if (content === undefined) return write();
    const project = engine.projectPath;
    await requireOneStatement(content, async () => evaluator, options.statementCheck ?? "on");
    if (engine.projectPath !== project) {
      throw new EngineError(
        "PROJECT_CHANGED",
        "the bound project changed while this memory was being checked; nothing was saved. Bind the right project and retry.",
      );
    }
    return write();
  };

  server.registerTool(
    "memory_search",
    {
      title: "Search memories",
      description:
        "Search stored memories before work. Pass the user's request as query; everything else is optional. Returns memory text with each hit's last-updated date, category and project, or a reply starting with `no matching memory`. Reads the project and global memory unless filters.scope narrows it; staging is hidden unless filters.includeStaging is true. hints boost ranking but never filter.",
      annotations: { readOnlyHint: true },
      inputSchema: {
        query: z.string().describe("The user's request, in full."),
        categories: z
          .array(CategorySchema)
          .min(1)
          .max(MAX_SEARCH_CATEGORIES)
          .optional()
          .describe("1 to 4 existing categories to search. Omit to search all."),
        filters: z
          .object({
            scope: z.enum(["both", "global", "project"]).optional(),
            includeStaging: z.boolean().optional(),
            minImportance: ImportanceSchema.optional(),
            subject: SubjectSchema.optional(),
            topics: ListFilterSchema.optional(),
            tags: ListFilterSchema.optional(),
            links: ListFilterSchema.optional(),
            time: z
              .object({
                field: z.enum(["created", "updated"]).optional(),
                preset: z.enum(["this_week", "this_month"]).optional(),
                from: z.string().optional(),
                to: z.string().optional(),
              })
              .optional(),
          })
          .optional(),
        hints: SearchHintsSchema.optional().describe("Topic, tag, link and category boosts. They never filter."),
        sort: z
          .object({
            by: z.enum(["relevance", "updated", "created", "importance"]),
            order: z.enum(["asc", "desc"]).optional(),
          })
          .optional(),
        limit: z.number().int().min(1).max(MAX_HITS).optional().describe(`Max hits, 1 to ${MAX_HITS}. Default ${MAX_HITS}.`),
        projectPath: ProjectPathSchema,
      },
    },
    ({ projectPath, ...input }) =>
      textReply(async () => {
        await binder.prepare(projectPath, input.filters?.scope);
        return renderMemoryContext(await retrieveMemories(engine, input, await evaluator), engine.projectPath);
      }),
  );

  server.registerTool(
    "memory_create",
    {
      title: "Create a memory",
      description:
        "Save one lasting claim. Returns the stored memory as JSON. scope defaults to project; use global for facts that hold in every repository. instruction, decision, constraint and mistake are searchable at once; preference, workflow and custom categories start in staging. A new category name too close to an existing one returns NEAR_CATEGORY.",
      annotations: { readOnlyHint: false },
      inputSchema: {
        scope: z.enum(["global", "project"]).optional().describe("project (default) or global."),
        category: CategorySchema.describe("Built-in or custom category. A missing custom category is created."),
        confirmNewCategory: ConfirmNewCategorySchema,
        content: z.string().describe(ONE_STATEMENT),
        subject: SubjectSchema.optional(),
        ...LABELS_SHAPE,
        importance: ImportanceSchema.optional().describe("0 to 1. Default 0.5."),
        projectPath: ProjectPathSchema,
      },
    },
    ({ projectPath, scope, ...fields }) =>
      jsonReply(async () => {
        await binder.prepare(projectPath, scope);
        return writeChecked(fields.content, () => engine.create({ ...fields, scope: createScope(engine, scope) }));
      }, "memory_create"),
  );

  server.registerTool(
    "memory_edit",
    {
      title: "Edit a memory",
      description:
        "Change fields of a memory by id. Fields you leave out keep their value. Setting category moves the memory (and may promote or demote it). Returns the updated memory as JSON.",
      annotations: { readOnlyHint: false },
      inputSchema: {
        currentCategory: CategorySchema.optional().describe("Category holding the memory now. Optional."),
        id: z.string().describe("Memory id from memory_map."),
        content: z.string().optional().describe(`Replacement text. ${ONE_STATEMENT}`),
        category: CategorySchema.optional().describe("New category; moves the memory."),
        confirmNewCategory: ConfirmNewCategorySchema,
        subject: SubjectSchema.nullable().optional().describe("null clears it."),
        ...LABELS_SHAPE,
        importance: ImportanceSchema.optional().describe("0 to 1."),
      },
    },
    ({ currentCategory, id, ...patch }) =>
      jsonReply(async () => {
        await binder.prepare(undefined, "both");
        return writeChecked(patch.content, () => engine.edit(currentCategory, id, patch));
      }, "memory_edit"),
  );

  server.registerTool(
    "memory_list_categories",
    {
      title: "List memory categories",
      description: "List category names as JSON: global, plus the project's when one is bound. Set scope to list one.",
      annotations: { readOnlyHint: true },
      inputSchema: {
        scope: z.enum(["global", "project"]).optional().describe("Omit for both."),
        projectPath: ProjectPathSchema,
      },
    },
    ({ projectPath, scope }) =>
      jsonReply(async () => {
        await binder.prepare(projectPath, scope);
        return engine.listCategoryNames(scope);
      }),
  );

  server.registerTool(
    "memory_map",
    {
      title: "Memory map",
      description:
        "JSON index of memories by category, with ids: lines_ids[i] is the id of lines[i]. Staging rows also give lines_categories[i]. Use it to find an id or category names.",
      annotations: { readOnlyHint: true },
      inputSchema: {
        scope: z.enum(["both", "global", "project"]).optional().describe("Defaults to both."),
        projectPath: ProjectPathSchema,
      },
    },
    ({ projectPath, scope = "both" }) =>
      jsonReply(async () => {
        await binder.prepare(projectPath, scope);
        return mapWithPaths(engine, scope);
      }),
  );

  server.registerTool(
    "memory_bind",
    {
      title: "Bind a project database",
      description:
        "Switch to another project folder; later project reads and writes go there. Creates its memory store if missing. Needed only when you change repositories or a call returns PROJECT_NOT_BOUND. Does not write AGENTS.md.",
      annotations: { readOnlyHint: false },
      inputSchema: {
        projectPath: z.string().describe("Existing project folder, absolute or `.`."),
      },
    },
    ({ projectPath }) => jsonReply(async () => engine.bind(projectPath)),
  );

  for (const tool of STAGING_TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        annotations: { readOnlyHint: false },
        inputSchema: TARGET_SHAPE,
      },
      ({ category, ...target }) =>
        jsonReply(async () => {
          await binder.prepare(undefined, "both");
          return tool.run(engine, category, target);
        }),
    );
  }

  return server;
}

export async function runStdio(engine: Engine, evaluator: PendingEvaluator, options: ServerOptions = {}): Promise<void> {
  const server = createServer(engine, evaluator, options);
  await server.connect(new StdioServerTransport());

  await new Promise<void>((resolve) => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      void server.close().finally(() => {
        engine.close();
        resolve();
      });
    };
    process.stdin.on("end", () => setTimeout(finish, 200));
    process.stdin.on("close", () => setTimeout(finish, 200));
  });
}
