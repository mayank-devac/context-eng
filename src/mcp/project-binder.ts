import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { existsSync } from "node:fs";
import path from "node:path";
import { errorMessage } from "../lib/errors.js";
import type { ScopeChoice } from "../memory/categories.js";
import { Engine } from "../memory/engine.js";
import { resolveProjectPath, type Layout } from "../memory/paths.js";
import { decideAutoBinding, type AutoBindFacts, type AutoBinding, type RootsFact } from "./bind-decision.js";

/** A client that never answers roots/list must not stall the first tool call for long. */
const ROOTS_TIMEOUT_MS = 2_000;
const SOURCE_LABEL = { root: "client's MCP root", git: "git top-level" } as const;

export interface BinderOptions {
  /** Where to look for a git repository when the client names no single root. */
  cwd: string;
  /** Never bound automatically. */
  home: string;
  log: (line: string) => void;
}

/** Auto-binding runs at most once per server. Concurrent first calls share one attempt. */
type AutoBindState = { kind: "untried" } | { kind: "tried"; attempt: Promise<void> };

export interface BindResult {
  projectPath: string;
  projectKey: string;
  created: boolean;
  maps: { global: string; project: string };
}

/**
 * Chooses the engine each tool call uses, one engine per project. Switching projects only changes which
 * engine later calls get; a call that is still waiting (for Jev, say) keeps the engine it was given.
 */
export class ProjectBinder {
  private state: AutoBindState = { kind: "untried" };
  /** What a call that names no project gets. */
  private current: Engine;
  /** Engines opened here, by project key. */
  private readonly opened = new Map<string, Engine>();

  constructor(
    private readonly initial: Engine,
    private readonly server: Server,
    private readonly options: BinderOptions,
  ) {
    this.current = initial;
  }

  /**
   * The engine for one tool call. An explicit `projectPath` always wins. Otherwise, when
   * the call may read project memory and nothing is bound yet, the server binds its own project once.
   */
  async engineFor(projectPath: string | undefined, reads: ScopeChoice | undefined): Promise<Engine> {
    if (projectPath !== undefined && projectPath.trim() !== "") {
      return this.select(projectPath).engine;
    }
    if (reads === "global" || this.current.projectPath !== undefined) return this.current;
    if (this.state.kind === "untried") this.state = { kind: "tried", attempt: this.autoBind() };
    await this.state.attempt;
    return this.current;
  }

  bind(projectPath: string): BindResult {
    const { engine, created } = this.select(projectPath);
    const { projectKey } = engine.layout;
    return {
      projectPath: engine.layout.projectPath,
      projectKey,
      created,
      maps: { global: engine.globalMapPath, project: engine.projectMapPath },
    };
  }

  /** Closes the engines opened here; the first engine belongs to whoever created it. */
  close(): void {
    for (const engine of this.opened.values()) engine.close();
    this.opened.clear();
  }

  private select(projectPath: string): { engine: Engine; created: boolean } {
    const layout = this.initial.layoutOf(projectPath);
    const created = !existsSync(layout.projectCatalogDb);
    this.current = this.opened.get(layout.projectKey) ?? this.open(layout);
    return { engine: this.current, created };
  }

  private open({ home, projectKey, projectPath }: Layout): Engine {
    if (this.initial.projectPath === projectPath) return this.initial;
    const engine = new Engine({ home, projectPath });
    this.opened.set(projectKey, engine);
    return engine;
  }

  private async autoBind(): Promise<void> {
    const decision = decideAutoBinding(await this.readFacts());
    this.options.log(`[context-eng] auto-bind: ${this.apply(decision)}`);
  }

  private async readFacts(): Promise<AutoBindFacts> {
    return {
      roots: await readRoots(this.server),
      gitTopLevel: findGitTopLevel(resolveProjectPath(this.options.cwd)),
      home: resolveProjectPath(this.options.home),
      realPath: resolveProjectPath,
    };
  }

  /** Returns a log line. A bind failure leaves the server unbound, so project calls get PROJECT_NOT_BOUND. */
  private apply(decision: AutoBinding): string {
    if (decision.kind === "none") return `no project bound (${decision.reason})`;
    // An explicit bind that landed while roots/list was in flight wins.
    if (this.current.projectPath !== undefined) return `kept ${this.current.projectPath}, bound explicitly meanwhile`;
    try {
      this.select(decision.path);
      return `bound ${decision.path} from the ${SOURCE_LABEL[decision.kind]}`;
    } catch (error) {
      return `could not bind ${decision.path}: ${errorMessage(error)}`;
    }
  }
}

async function readRoots(server: Server): Promise<RootsFact> {
  if (server.getClientCapabilities()?.roots === undefined) return { kind: "unsupported" };
  try {
    const { roots } = await server.listRoots(undefined, { timeout: ROOTS_TIMEOUT_MS });
    return { kind: "listed", uris: roots.map((root) => root.uri) };
  } catch (error) {
    return { kind: "failed", error: errorMessage(error) };
  }
}

/** Like `git rev-parse --show-toplevel`, without a subprocess: `.git` is a folder, or a file in worktrees. */
export function findGitTopLevel(start: string): string | undefined {
  let folder = start;
  while (true) {
    if (existsSync(path.join(folder, ".git"))) return folder;
    const parent = path.dirname(folder);
    if (parent === folder) return undefined;
    folder = parent;
  }
}
