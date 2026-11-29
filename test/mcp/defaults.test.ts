import { mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeFolders, openInProcessServer, type ClientRoots, type InProcessServer } from "./harness.js";

type Created = { memory: { id: string; scope: string; staging: boolean }; projectPath?: string };
type Failure = { error: string; message: string };

const SAVE = { category: "decision", content: "Keep the project bound for this test." };

let folders: ReturnType<typeof makeFolders>;
let open: InProcessServer[];

beforeEach(() => {
  folders = makeFolders();
  open = [];
});

afterEach(async () => {
  for (const server of open) await server.close();
  folders.cleanup();
});

async function waitFor(condition: () => boolean): Promise<void> {
  while (!condition()) await new Promise((resolve) => setTimeout(resolve, 5));
}

async function start(cwd: string, roots?: ClientRoots): Promise<InProcessServer> {
  const server = await openInProcessServer({ cwd, home: folders.home, contextHome: folders.contextHome, roots });
  open.push(server);
  return server;
}

describe("MCP auto-bind: the project is found without projectPath", () => {
  it("binds the client's only MCP root", async () => {
    const server = await start(folders.plain, { kind: "folders", folders: [folders.repo] });
    const created = await server.json<Created>("memory_create", SAVE);
    expect(created.memory.scope).toBe("project");
    expect(created.projectPath).toBe(realpathSync(folders.repo));
    expect(server.logs.join("\n")).toContain("from the client's MCP root");
  });

  it("binds the git top-level of the working directory when the client has no roots", async () => {
    const nested = path.join(folders.repo, "src", "deep");
    mkdirSync(nested, { recursive: true });
    const server = await start(nested);
    const created = await server.json<Created>("memory_create", SAVE);
    expect(created.projectPath).toBe(realpathSync(folders.repo));
  });

  it("falls back to git when roots/list fails or lists several folders", async () => {
    for (const roots of [{ kind: "fail" }, { kind: "folders", folders: [folders.plain, folders.home] }] as const) {
      const server = await start(folders.repo, roots);
      expect((await server.json<Created>("memory_create", SAVE)).projectPath).toBe(realpathSync(folders.repo));
    }
  });

  it("refuses to bind the home folder, even when it is a git repository", async () => {
    mkdirSync(path.join(folders.home, ".git"));
    const server = await start(folders.home);
    const refused = await server.call("memory_search", { query: "anything" });
    expect(refused).toEqual({
      isError: true,
      text: "PROJECT_NOT_BOUND: pass projectPath or call memory_bind before using project memory",
    });
    expect(server.logs.join("\n")).toContain("the git top-level is the home folder");
  });

  it("lets an explicit projectPath win and keeps it for later calls", async () => {
    const server = await start(folders.repo, { kind: "folders", folders: [folders.repo] });
    const listed = await server.json<{ project: { projectPath: string } }>("memory_list_categories", {
      projectPath: folders.plain,
    });
    expect(listed.project.projectPath).toBe(realpathSync(folders.plain));
    expect((await server.json<Created>("memory_create", SAVE)).projectPath).toBe(realpathSync(folders.plain));
    expect(server.rootsRequests()).toBe(0);
  });

  it("lets memory_bind win over auto-bind", async () => {
    const server = await start(folders.repo);
    await server.json("memory_bind", { projectPath: folders.plain });
    expect((await server.json<Created>("memory_create", SAVE)).projectPath).toBe(realpathSync(folders.plain));
  });

  it("keeps a memory_bind that lands while roots/list is still in flight", async () => {
    let answerRoots = () => {};
    const answerAfter = new Promise<void>((resolve) => { answerRoots = resolve; });
    const server = await start(folders.plain, { kind: "folders", folders: [folders.repo], answerAfter });
    const search = server.call("memory_search", { query: "while roots are pending" });
    await waitFor(() => server.rootsRequests() === 1);
    await server.json("memory_bind", { projectPath: folders.plain });
    answerRoots();
    await search;
    expect((await server.json<Created>("memory_create", SAVE)).projectPath).toBe(realpathSync(folders.plain));
    expect(server.logs.join("\n")).toContain("bound explicitly meanwhile");
  });

  it("asks for roots once per server, and not at all for global-only calls", async () => {
    const server = await start(folders.plain, { kind: "folders", folders: [] });
    await server.call("memory_create", { ...SAVE, scope: "global" });
    await server.call("memory_map", { scope: "global" });
    expect(server.rootsRequests()).toBe(0);
    await server.call("memory_search", { query: "first" });
    await server.call("memory_search", { query: "second" });
    expect(server.rootsRequests()).toBe(1);
  });
});

describe("MCP defaults: fewer required parameters", () => {
  it("memory_create without scope and without a project asks for scope global or projectPath", async () => {
    const server = await start(folders.plain);
    const refused = await server.call("memory_create", SAVE);
    expect(refused.isError).toBe(true);
    const failure = JSON.parse(refused.text) as Failure;
    expect(failure.error).toBe("PROJECT_NOT_BOUND");
    expect(failure.message).toContain('scope: "global"');
    expect(failure.message).toContain("projectPath");
    const global = await server.json<Created>("memory_create", { ...SAVE, scope: "global" });
    expect(global.memory.scope).toBe("global");
  });

  it("edit, promote, demote and delete find a memory by id alone", async () => {
    const server = await start(folders.repo);
    const created = await server.json<Created>("memory_create", { category: "research", content: "Compare routers." });
    const { id } = created.memory;
    expect(created.memory.staging).toBe(true);

    const edited = await server.json<{ importance: number }>("memory_edit", { id, importance: 0.9 });
    expect(edited.importance).toBe(0.9);
    expect((await server.json<{ staging: boolean }>("memory_promote", { id })).staging).toBe(false);
    expect((await server.json<{ staging: boolean }>("memory_demote", { id })).staging).toBe(true);
    expect(await server.json("memory_delete", { id })).toEqual({ id, deleted: true });
  });

  it("still accepts the category parameters agents already send", async () => {
    const server = await start(folders.repo);
    const { memory } = await server.json<Created>("memory_create", {
      scope: "project",
      category: "research",
      content: "Keep category parameters working.",
    });
    const edited = await server.json<{ content: string }>("memory_edit", {
      currentCategory: "research",
      id: memory.id,
      content: "Keep old category parameters working.",
    });
    expect(edited.content).toBe("Keep old category parameters working.");
    await server.call("memory_create", SAVE);
    const narrowed = await server.json<Failure>("memory_promote", { category: "decision", id: memory.id });
    expect(narrowed).toEqual({ error: "NOT_FOUND", message: `memory ${memory.id} not found in category decision` });
  });
});
