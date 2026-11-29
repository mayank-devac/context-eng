import { readFileSync } from "node:fs";
import path from "node:path";
import { POSTSESSION_OWNER, RECALL_OWNER } from "../constants/strings.js";
import { promptPath } from "../lib/package-root.js";
import { installOwnedFiles, type ScopeOptions, scopeBase } from "./owned-files.js";
import { fillTemplate, postsessionInstructions } from "./postsession.js";
import { HOST_SPECS } from "./specs.js";

export { opencodeRulesFile, type OpencodeRulesFile } from "./specs.js";

// OpenCode has no shell prompt hook, so recall and postsession are installed as
// custom commands (markdown templates) that ask the model to use the MCP tools.

type CommandName = "recall" | "postsession";
export interface OpencodeCommandOptions extends ScopeOptions { name: CommandName; enabled: boolean; env?: NodeJS.ProcessEnv }

const OWNERS: Record<CommandName, string> = { recall: RECALL_OWNER, postsession: POSTSESSION_OWNER };

const PROJECT_BINDING = "Resolve the root of the project open in this OpenCode session. Pass that absolute projectPath to every " +
  "project-scoped memory tool, even from a nested working directory. If the correct root is unclear, ask before writing; " +
  "never reuse another project's binding.";

function template(name: CommandName): string {
  const text = readFileSync(promptPath(name, "opencode", `${name}.md`), "utf8");
  return name === "recall" ? text : fillTemplate(text, { instructions: postsessionInstructions(), project_binding: PROJECT_BINDING });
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
