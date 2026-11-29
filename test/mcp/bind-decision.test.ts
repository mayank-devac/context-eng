import fc from "fast-check";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { decideAutoBinding, type AutoBindFacts, type RootsFact } from "../../src/mcp/bind-decision.js";

const HOME = "/home/ada";
const APP = "/home/ada/code/app";
const OTHER = "/home/ada/code/other";
const fileUri = (folder: string) => pathToFileURL(folder).href;

function facts(roots: RootsFact, gitTopLevel?: string): AutoBindFacts {
  return { roots, gitTopLevel, home: HOME, realPath: (folder) => folder };
}

describe("decideAutoBinding: which project a call binds when it names none", () => {
  it("binds the client's only file:// root", () => {
    expect(decideAutoBinding(facts({ kind: "listed", uris: [fileUri(APP)] }, OTHER))).toEqual({ kind: "root", path: APP });
  });

  it("ignores roots that are not file:// URIs", () => {
    const roots: RootsFact = { kind: "listed", uris: ["https://example.com/repo", fileUri(APP)] };
    expect(decideAutoBinding(facts(roots))).toEqual({ kind: "root", path: APP });
  });

  it.each([
    ["no roots", { kind: "listed", uris: [] }],
    ["two file:// roots", { kind: "listed", uris: [fileUri(APP), fileUri(OTHER)] }],
    ["a root on another host", { kind: "listed", uris: ["file://server/share/app"] }],
    ["the home folder as the only root", { kind: "listed", uris: [fileUri(HOME)] }],
    ["a client without roots", { kind: "unsupported" }],
    ["a failed roots/list", { kind: "failed", error: "timed out" }],
  ] satisfies Array<[string, RootsFact]>)("falls back to the git top-level for %s", (_, roots) => {
    expect(decideAutoBinding(facts(roots, OTHER))).toEqual({ kind: "git", path: OTHER });
  });

  it("refuses the home folder as the git top-level", () => {
    const decision = decideAutoBinding(facts({ kind: "unsupported" }, `${HOME}/`));
    expect(decision).toEqual({
      kind: "none",
      reason: "client does not offer MCP roots; the git top-level is the home folder",
    });
  });

  it("binds nothing outside a git repository and says why", () => {
    const decision = decideAutoBinding(facts({ kind: "listed", uris: [fileUri(APP), fileUri(OTHER)] }));
    expect(decision).toEqual({
      kind: "none",
      reason: "client listed 2 file:// roots, not exactly 1; working directory is not inside a git repository",
    });
  });

  it("never binds the home folder, whatever the facts", () => {
    const folder = fc.constantFrom(HOME, `${HOME}/`, APP, OTHER);
    const roots: fc.Arbitrary<RootsFact> = fc.oneof(
      fc.constant({ kind: "unsupported" as const }),
      fc.constant({ kind: "failed" as const, error: "x" }),
      fc.array(folder, { maxLength: 3 }).map((folders) => ({ kind: "listed" as const, uris: folders.map(fileUri) })),
    );
    fc.assert(fc.property(roots, fc.option(folder, { nil: undefined }), (rootsFact, git) => {
      const decision = decideAutoBinding(facts(rootsFact, git));
      expect(decision.kind === "none" || decision.path !== HOME).toBe(true);
    }));
  });
  it("refuses a root that reaches the home folder through a symlink", () => {
    // /home/ada is a symlink to /data/home/ada; `home` arrives already resolved.
    const realPath = (folder: string) => folder.replace(/^\/home\/ada(?=\/|$)/, "/data/home/ada");
    const decision = decideAutoBinding({
      roots: { kind: "listed", uris: [fileUri(HOME)] },
      gitTopLevel: undefined,
      home: "/data/home/ada",
      realPath,
    });
    expect(decision.kind).toBe("none");
  });
});
