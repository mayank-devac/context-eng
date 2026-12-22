// Markers around the context-eng instructions block that init writes into
// rules files (AGENTS.md, CLAUDE.md, ...). doctor looks for the same start marker.
export const MARKER_START = "<!-- context-eng:start -->";
export const MARKER_END = "<!-- context-eng:end -->";

/** The npm package name, which is also the MCP server name in every host config. */
export const PACKAGE_NAME = "context-eng";

// Owner tags. Installers change or remove only the files and hook handlers that carry their tag.
export const RECALL_OWNER = "context-eng:recall";
export const POSTSESSION_OWNER = "context-eng:postsession";
export const RECALL_OWNER_FLAG = "--context-eng-recall";
export const POSTSESSION_OWNER_FLAG = "--context-eng-postsession";
export const PROMPT_REFRAME_OWNER = "context-eng:prompt-reframe";
export const PROMPT_ENHANCE_OWNER_FLAG = "--context-eng-prompt-enhance";

// Environment variables the user can set.
export const HOME_ENV = "CONTEXT_ENG_HOME";
export const PROJECT_ENV = "CONTEXT_ENG_PROJECT";
export const STATEMENT_CHECK_ENV = "CONTEXT_ENG_STATEMENT_CHECK";
