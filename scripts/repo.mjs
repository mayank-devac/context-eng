// Helpers shared by the scripts in this folder: the checkout root, git, frontmatter, and the
// "run main() only when started directly" guard that lets tests import a script.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The markers around the synced instructions block (src/constants/strings.ts has the same pair). */
export const INSTRUCTION_MARKERS = ["<!-- context-eng:start -->", "<!-- context-eng:end -->"];

/** YAML frontmatter at the top of a Markdown file; group 1 is its body. */
export const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/;

/** Runs git in `cwd`. Returns stdout, or null when git fails (no git, not a repository, unknown ref). */
export function git(args, cwd = REPO) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

/** Exits with `main(argv)` when `moduleUrl` is the script node was started with. */
export function runIfMain(moduleUrl, main) {
  if (process.argv[1] && moduleUrl === pathToFileURL(path.resolve(process.argv[1])).href) {
    process.exit(main(process.argv.slice(2)));
  }
}
