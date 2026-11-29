import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertNever, errorMessage } from "../lib/errors.js";

/** What the MCP client said about its workspace roots. */
export type RootsFact =
  | { kind: "unsupported" }
  | { kind: "failed"; error: string }
  | { kind: "listed"; uris: readonly string[] };

/** Everything the auto-bind decision looks at. The I/O shell gathers it once per server. */
export interface AutoBindFacts {
  roots: RootsFact;
  /** Nearest folder at or above the server's working directory that holds `.git`. */
  gitTopLevel: string | undefined;
  /** The user's home folder, as a real path. It is never bound automatically. */
  home: string;
  /** Resolves symlinks, so a root spelled through a symlinked home still matches `home`. */
  realPath: (folder: string) => string;
}

/** The project to bind when a call names none, and where it came from. */
export type AutoBinding =
  | { kind: "root"; path: string }
  | { kind: "git"; path: string }
  | { kind: "none"; reason: string };

type Candidate = { kind: "use"; path: string } | { kind: "skip"; reason: string };

/** First match wins: the client's only `file://` root, then the git top-level. Never the home folder. */
export function decideAutoBinding(facts: AutoBindFacts): AutoBinding {
  const root = rootCandidate(facts.roots, facts);
  if (root.kind === "use") return { kind: "root", path: root.path };
  const git = gitCandidate(facts.gitTopLevel, facts);
  if (git.kind === "use") return { kind: "git", path: git.path };
  return { kind: "none", reason: `${root.reason}; ${git.reason}` };
}

type HomeCheck = Pick<AutoBindFacts, "home" | "realPath">;

function rootCandidate(roots: RootsFact, home: HomeCheck): Candidate {
  switch (roots.kind) {
    case "unsupported":
      return skip("client does not offer MCP roots");
    case "failed":
      return skip(`roots/list failed: ${roots.error}`);
    case "listed":
      return onlyFileRoot(roots.uris, home);
    default:
      return assertNever(roots);
  }
}

function onlyFileRoot(uris: readonly string[], home: HomeCheck): Candidate {
  const fileRoots = uris.filter((uri) => uri.startsWith("file://"));
  const only = fileRoots.length === 1 ? fileRoots[0] : undefined;
  if (only === undefined) return skip(`client listed ${fileRoots.length} file:// roots, not exactly 1`);
  let folder: string;
  try {
    folder = fileURLToPath(only);
  } catch (error) {
    return skip(`root ${only} is not a local folder: ${errorMessage(error)}`);
  }
  return awayFromHome(folder, "the only root", home);
}

function gitCandidate(topLevel: string | undefined, home: HomeCheck): Candidate {
  if (topLevel === undefined) return skip("working directory is not inside a git repository");
  return awayFromHome(topLevel, "the git top-level", home);
}

function awayFromHome(folder: string, label: string, { home, realPath }: HomeCheck): Candidate {
  const resolved = realPath(path.resolve(folder));
  if (resolved === realPath(path.resolve(home))) return skip(`${label} is the home folder`);
  return { kind: "use", path: resolved };
}

function skip(reason: string): Candidate {
  return { kind: "skip", reason };
}
