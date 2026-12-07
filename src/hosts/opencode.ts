import path from "node:path";
import { POSTSESSION_OWNER, PROMPT_REFRAME_OWNER, RECALL_OWNER } from "../constants/strings.js";
import { readPrompt } from "../lib/package-root.js";
import { installOwnedFiles, type ScopeOptions, scopeBase } from "./owned-files.js";
import { renderPostsession } from "./postsession.js";
import { HOST_SPECS } from "./specs.js";

// OpenCode has no shell prompt hook, so recall, postsession and prompt-reframe are
// installed as custom commands (markdown templates) the user runs by name.

export type CommandName = "recall" | "postsession" | "prompt-reframe";
export interface OpencodeCommandOptions extends ScopeOptions { name: CommandName; enabled: boolean; env?: NodeJS.ProcessEnv }

const OWNERS: Record<CommandName, string> = { recall: RECALL_OWNER, postsession: POSTSESSION_OWNER, "prompt-reframe": PROMPT_REFRAME_OWNER };

const PROJECT_BINDING = "Resolve the root of the project open in this OpenCode session. Pass that absolute projectPath to every " +
  "project-scoped memory tool, even from a nested working directory. If the correct root is unclear, ask before writing; " +
  "never reuse another project's binding.";

function template(name: CommandName): string {
  const text = readPrompt(name, "opencode", `${name}.md`);
  return name === "postsession" ? renderPostsession(text, PROJECT_BINDING) : text;
}

/** Installs (or with enabled false, removes) one owned OpenCode command file. Returns the files changed. */
export function installOpencodeCommand(options: OpencodeCommandOptions): string[] {
  const { name } = options;
  const commands = HOST_SPECS.opencode.memory;
  const dir = options.scope === "global"
    ? commands.global(options.home, options.env ?? process.env)
    : path.join(scopeBase(options, name), commands.project);
  return installOwnedFiles({
    enabled: options.enabled, owner: OWNERS[name], what: `${name} command`, label: `OpenCode ${name} command`,
    files: [{ file: path.join(dir, `${name}.md`), render: () => template(name) }],
  }, options.fileOps);
}
