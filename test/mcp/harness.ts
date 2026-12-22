import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createServer, type Jev } from "../../src/mcp/server.js";
import { Engine } from "../../src/memory/engine.js";
import type { StatementCheck } from "../../src/retrieval/statement.js";

/** Never asks Jev, and never reads a key from the environment or the keychain. */
const LOCAL_ONLY: Jev = { available: () => false, evaluate: async () => [], oneStatementProbability: async () => 0 };

/**
 * What the test client answers to roots/list: no roots capability, an error, or these folders
 * (once `answerAfter` settles, when given).
 */
export type ClientRoots =
  | { kind: "none" }
  | { kind: "fail" }
  | { kind: "folders"; folders: readonly string[]; answerAfter?: Promise<void> };

export interface ToolReply {
  isError: boolean;
  text: string;
}

export interface InProcessServer {
  client: Client;
  logs: string[];
  /** How many times the server asked the client for its roots. */
  rootsRequests: () => number;
  call: (name: string, args?: Record<string, unknown>) => Promise<ToolReply>;
  /** Parses a JSON tool reply. */
  json: <T>(name: string, args?: Record<string, unknown>) => Promise<T>;
  close: () => Promise<void>;
}

/** An MCP client and server in one process, wired through linked in-memory transports. */
export async function openInProcessServer(options: {
  cwd: string;
  home: string;
  contextHome: string;
  roots?: ClientRoots | undefined;
  jev?: Jev;
  statementCheck?: StatementCheck;
}): Promise<InProcessServer> {
  const roots = options.roots ?? { kind: "none" };
  const engine = new Engine({ home: options.contextHome });
  const logs: string[] = [];
  const server = createServer(engine, options.jev ?? LOCAL_ONLY, {
    cwd: options.cwd,
    home: options.home,
    log: (line) => logs.push(line),
    ...(options.statementCheck === undefined ? {} : { statementCheck: options.statementCheck }),
  });
  const client = new Client(
    { name: "context-eng-in-process-test", version: "0.0.0" },
    roots.kind === "none" ? {} : { capabilities: { roots: {} } },
  );
  let rootsRequests = 0;
  if (roots.kind !== "none") {
    client.setRequestHandler(ListRootsRequestSchema, async () => {
      rootsRequests += 1;
      if (roots.kind === "fail") throw new Error("roots are not available");
      await roots.answerAfter;
      return { roots: roots.folders.map((folder) => ({ uri: pathToFileURL(folder).href })) };
    });
  }
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<ToolReply> => {
    const result = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: Array<{ type: string; text?: string }>;
    };
    return { isError: result.isError === true, text: result.content[0]?.text ?? "" };
  };
  return {
    client,
    logs,
    rootsRequests: () => rootsRequests,
    call,
    json: async <T>(name: string, args: Record<string, unknown> = {}) => JSON.parse((await call(name, args)).text) as T,
    close: async () => {
      await client.close();
      await server.close();
      engine.close();
    },
  };
}

/** Temporary folders for one test: a context home, a user home, a git repository and a plain folder. */
export function makeFolders(): {
  contextHome: string;
  home: string;
  repo: string;
  plain: string;
  cleanup: () => void;
} {
  const base = mkdtempSync(path.join(os.tmpdir(), "ce-mcp-bind-"));
  const folder = (name: string) => {
    const dir = path.join(base, name);
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  const repo = folder("repo");
  mkdirSync(path.join(repo, ".git"));
  return {
    contextHome: folder("context"),
    home: folder("home"),
    repo,
    plain: folder("plain"),
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  };
}
