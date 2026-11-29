import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { existsSync } from "node:fs";
import path from "node:path";
import { errorMessage } from "../lib/errors.js";
import type { ScopeChoice } from "../memory/categories.js";
import type { Engine } from "../memory/engine.js";
import { resolveProjectPath } from "../memory/paths.js";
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

/** The I/O around `decideAutoBinding`: reads roots and the git folder, then binds the engine. */
export class ProjectBinder {
  private state: AutoBindState = { kind: "untried" };

  constructor(
    private readonly engine: Engine,
    private readonly server: Server,
    private readonly options: BinderOptions,
  ) {}

  /**
   * Binds the project a tool call should use. An explicit `projectPath` always wins. Otherwise, when
   * the call may read project memory and nothing is bound yet, the server binds its own project once.
   */
  async prepare(projectPath: string | undefined, reads: ScopeChoice | undefined): Promise<void> {
    if (projectPath !== undefined && projectPath.trim() !== "") {
      this.engine.bind(projectPath);
      return;
    }
    if (reads === "global" || this.engine.projectPath !== undefined) return;
    if (this.state.kind === "untried") this.state = { kind: "tried", attempt: this.autoBind() };
    await this.state.attempt;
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

  /** Returns a log line. A bind failure leaves the engine unbound, so project calls get PROJECT_NOT_BOUND. */
  private apply(decision: AutoBinding): string {
    if (decision.kind === "none") return `no project bound (${decision.reason})`;
    // An explicit bind that landed while roots/list was in flight wins.
    if (this.engine.projectPath !== undefined) return `kept ${this.engine.projectPath}, bound explicitly meanwhile`;
    try {
      this.engine.bind(decision.path);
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
