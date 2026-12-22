# context-eng

<p align="center">
  <a href="https://github.com/mayank-devac/context-eng/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/mayank-devac/context-eng/actions/workflows/ci.yml/badge.svg?branch=master"></a>
  <a href="https://www.npmjs.com/package/context-eng"><img alt="npm version" src="https://img.shields.io/npm/v/context-eng.svg"></a>
  <a href="https://www.npmjs.com/package/context-eng"><img alt="npm downloads" src="https://img.shields.io/npm/dm/context-eng.svg"></a>
  <a href="https://nodejs.org"><img alt="Node.js" src="https://img.shields.io/node/v/context-eng.svg"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-yellow.svg"></a>
</p>

<p align="center">
  <img alt="Windows supported" src="https://img.shields.io/badge/Windows-supported-007ec6">
  <img alt="macOS supported" src="https://img.shields.io/badge/macOS-supported-007ec6">
  <img alt="Linux supported" src="https://img.shields.io/badge/Linux-supported-007ec6">
</p>

<p align="center">
  <a href="INSTALL.md"><img alt="Claude Code supported" src="https://img.shields.io/badge/Claude_Code-supported-8a2be2"></a>
  <a href="INSTALL.md"><img alt="Codex supported" src="https://img.shields.io/badge/Codex-supported-8a2be2"></a>
  <a href="INSTALL.md"><img alt="Cursor supported" src="https://img.shields.io/badge/Cursor-supported-8a2be2"></a>
  <a href="INSTALL.md"><img alt="OpenCode supported" src="https://img.shields.io/badge/OpenCode-supported-8a2be2"></a>
  <a href="INSTALL.md"><img alt="Antigravity supported" src="https://img.shields.io/badge/Antigravity-supported-8a2be2"></a>
</p>

Local project memory router for Codex, Claude Code, Cursor, OpenCode, and Antigravity. Memories live in one SQLite database per each category, with SQLite FTS5 for local retrieval and TypeSafe Jev filtering for semantic relevance.

## Features

### Memory

| Feature | Context: why it helps | How to use |
| --- | --- | --- |
| Project and global memory | Keeps one repo's facts apart from facts that apply everywhere | `scope: project` or `global` ([details](#project-and-global)) |
| Categories | Groups decisions, mistakes, constraints, preferences, workflows, instructions and your own categories | `memory_list_categories` |
| Staging | Preferences, workflows and custom categories stay out of search until you approve them | `memory_promote`, `memory_demote` |
| Memory management | Save, fix, browse and remove memories from your agent | `memory_create`, `memory_edit`, `memory_map`, `memory_delete` ([tools](#tools)) |
| Duplicate category guard | Stops near-identical names such as `batch-probe` and `batch_probe` | Automatic ([details](#data-layout-and-migration)) |

### Search

| Feature | Context: why it helps | How to use |
| --- | --- | --- |
| Local search | Works offline and without a key, using SQLite FTS5 | Automatic |
| Semantic relevance | TypeSafe Jev keeps only memories that fit your prompt, with local fallback if it fails | Add a key in `context-eng init` ([details](#search-behavior)) |
| Filters and hints | Narrow by topic, tag, link, time or importance; hints only boost ranking | `memory_search` ([example](#memory-search)) |
| Automatic project detection | The agent reads the right repo's memory without setup | Automatic, or `memory_bind` |

### Prompt box and terminal

| Feature | Context: why it helps | How to use |
| --- | --- | --- |
| Manual recall | See past context before starting a task | `/recall` or `$recall` ([setup](#recall-from-the-agent-prompt-box)) |
| Automatic recall | Adds relevant memories before every prompt (Claude Code, Codex) | `context-eng init --recall automatic` |
| Postsession save | Saves at most one new learning, only when you ask | `/postsession` or `$postsession` ([setup](#save-a-learning-manually)) |
| Prompt reframe | Rewrites a rough prompt with expert terms and a "done when" line | `/prompt-reframe` ([setup](#reframe-a-prompt-before-you-send-it)) |
| Terminal recall | Fetch context to paste into any agent | `context-eng recall --query "..."` ([details](#recall-memories-from-a-terminal)) |

### Setup and safety

| Feature | Context: why it helps | How to use |
| --- | --- | --- |
| Guided setup | Connects Claude Code, Codex, Cursor and OpenCode and keeps your other settings | `context-eng init` |
| Plugin | One package for Claude Code, Codex, Cursor, Antigravity and OpenCode | [INSTALL.md](INSTALL.md) |
| Health check | Finds broken or slow startup entries without changing files | `context-eng doctor` |
| Secure key storage | The API key stays in your OS keychain, not in the project | `context-eng init` |
| Safe changes | Hook setup rolls back on failure and a copy limit stops process loops | Automatic ([details](#built-in-safety-014)) |

## Install with your agent

Copy this into your coding agent's prompt:

```text
Install the context-eng memory plugin from https://github.com/mayank-devac/context-eng. Follow the "For agents" steps in the repo's INSTALL.md.
```

Or follow [INSTALL.md](INSTALL.md) yourself. It covers the plugin for Claude Code, Codex, Cursor, Antigravity (`agy`), and OpenCode, and the npm + `context-eng init` route below.

## Use

- Requires Node.js 20 or newer.
- Run the command from within your project repository, not from your home directory.

### Install

Pick one. Both install the CLI globally and run `context-eng init`.

<details open>
<summary><strong>curl</strong> (one line)</summary>

```sh
curl -fsSL https://raw.githubusercontent.com/mayank-devac/context-eng/master/install.sh | sh
```

[`install.sh`](install.sh) checks for Node.js 20+, then runs the npm steps below. Pass flags to `init` after `sh -s --`:

```sh
curl -fsSL https://raw.githubusercontent.com/mayank-devac/context-eng/master/install.sh | sh -s -- --recall manual
```

</details>

<details>
<summary><strong>npm</strong> (one line or step by step)</summary>

One line (`&&` runs setup only if the install succeeds):

```sh
npm install -g context-eng@latest --prefer-online --registry https://registry.npmjs.org &&
context-eng init
```

Or step by step:

1. Install the command globally:

   ```sh
   npm install -g context-eng@latest
   ```

2. Set up context-eng:

   ```sh
   context-eng init
   ```

</details>

Restart Claude Code, Codex, Cursor, or OpenCode after setup so they load the memory tools. To enable manual saving as well, see [Save a learning manually](#save-a-learning-manually).

A global install matters: `init` then writes the full path to `node` and to the installed `context-eng` into your app configs. Your apps start that exact file, in any folder, with no download and no lookup.

### Try without installing

```bash
npx context-eng@latest init
```

```bash
pnpm dlx context-eng init
```

This works, but the apps then start the server with `npx -y context-eng mcp`, and `init` prints a warning. `npx` finds the package by name starting from the current folder. So inside any folder whose `package.json` is also named `context-eng`, it runs that folder's code instead. Install globally when you keep using it.

### Install from GitHub Packages

The same package is also published to GitHub Packages as [`@mayank-devac/context-eng`](https://github.com/mayank-devac/context-eng/pkgs/npm/context-eng). npmjs.org stays the main source; use this one only if you need it. GitHub needs a token for npm installs, even for public packages, so first give your `gh` token the `read:packages` scope:

```sh
gh auth refresh -s read:packages
```

```sh
npm install -g @mayank-devac/context-eng@latest \
  --@mayank-devac:registry=https://npm.pkg.github.com \
  --//npm.pkg.github.com/:_authToken="$(gh auth token)"
context-eng init
```

Use the scoped `--@mayank-devac:registry` flag, not `--registry`. Otherwise npm looks for the dependencies (`zod`, `better-sqlite3`, …) on GitHub too, and the install fails with a 404.

It installs the same `context-eng` command. Don't install both packages globally at once, because each would overwrite the other's `context-eng` command.

### Update

```sh
npm install -g context-eng@latest --prefer-online --registry https://registry.npmjs.org
```

Then restart Claude Code, Codex, Cursor, or OpenCode so they load the new version, and run `context-eng doctor`. If you also switched Node versions, your apps still start the old copy: `doctor` shows `WARN ... starts <old version>`. Rerun `context-eng init` and say yes to replacing the entry.

From a checkout of this repo, `npm run update-device` does the same install, repairs a stale vite-plus `context-eng` link if it finds one, prints the installed version, and runs `doctor`.

### Check your setup: `context-eng doctor`

```sh
context-eng doctor
```

`doctor` only reads files. It never changes them. It checks every place that starts context-eng:

- MCP servers in `~/.claude.json`, `~/.cursor/mcp.json`, `~/.codex/config.toml`, and OpenCode's `opencode.json`/`opencode.jsonc` (in `~/.config/opencode/`, the project root, and the project's `.opencode/`). A `.jsonc` file with comments that mentions `context-eng` is reported as `WARN`, because `doctor` cannot read JSONC
- prompt hooks in `~/.claude/settings.json`, `~/.codex/hooks.json`, and the current project's `.claude/` and `.codex/` hook files

Each line is `ok`, `WARN` (starts through `npx`/`pnpm dlx`, an older version than the one you are running, or a source folder), or `ERROR` (points at a file that no longer exists, for example after you switch or remove a Node version). It exits with code 1 when it finds a problem. Use `--project <path>` to check another project's hook files.

### Fix common problems

| Symptom | Cause | Fix |
|---|---|---|
| `doctor` shows `ERROR ... missing .../bin/node` | You upgraded or removed the Node version context-eng was installed with | `npm install -g context-eng`, then `context-eng init` (and `context-eng init --recall manual` if you use hooks) |
| `doctor` shows `WARN ... uses npx` | Setup ran from `npx`/`pnpm dlx` | Install globally (above), rerun `context-eng init`, and say yes to replacing the old entry |
| `doctor` shows `WARN ... starts <old version>` | You updated context-eng under another Node version, so the app still starts the old copy | `context-eng init`, and say yes to replacing the old entry (and `context-eng init --recall manual` if you use hooks) |
| Memory tools missing in the app | App not restarted, or setup skipped it | Restart the app; run `context-eng doctor` |
| `readlink ~/.vite-plus/bin/context-eng` points at an older Node version | A vite-plus update moved its link back | `npm run update-device` from the repo, or `ln -sf "$(npm prefix -g)/bin/context-eng" ~/.vite-plus/bin/context-eng` |
| `context-eng: refusing to start: N copies are already nested` | Something keeps starting context-eng in a loop; the copy limit stopped it | Run `context-eng doctor` and fix what it reports |
| CPU stuck at 100% with many `sh`/`context-eng` processes (versions before 0.1.4) | An old `npx` cache link plus a missing `#!` line made copies start copies | Quit the apps, run `pkill -STOP -f context-eng; pkill -KILL -f context-eng`, delete stale `~/.npm/_npx` folders, then install 0.1.4 globally and rerun `init` |

### Built-in safety (0.1.4+)

- Every file that can be run as a command starts with `#!/usr/bin/env node`, so the system always runs it with Node, never as a shell script.
- Copy limit: each run sets `CONTEXT_ENG_DEPTH`. context-eng never starts itself, so normal depth is 1. If copies start copies, the third nested copy exits at once (in a few milliseconds) instead of starting more.

### Uninstall

```sh
npm uninstall -g context-eng
```

Then remove the `context-eng` entry from `~/.claude.json`, `~/.cursor/mcp.json`, `[mcp_servers.context-eng]` in `~/.codex/config.toml`, and `mcp.context-eng` or `mcp.servers.context-eng` in `~/.config/opencode/opencode.json`. Also remove any hook whose command contains `context-eng` in `~/.claude/settings.json` or `~/.codex/hooks.json`, and the `recall.md`/`postsession.md` commands in `~/.config/opencode/commands/`. Your memories stay in `~/.context` (or `$CONTEXT_ENG_HOME`) until you delete that folder.

To set up a different folder than the one you are in:

```bash
context-eng init --project /path/to/repo
```

`init` asks for a TypeSafe API key. The prompt is hidden. Press Enter to skip. A saved key is kept if you press Enter again; type a new key to replace it. The key goes in the OS keychain (macOS Keychain, Windows Credential Manager, or libsecret), not into the project.

In a terminal, `init` lists Cursor, Claude Code, Codex, and OpenCode. Installed ones start selected. Space turns one off. Enter writes a user-level MCP server only for the ones left selected. A different existing `context-eng` server needs an explicit yes before replacement. Without a terminal, `init` skips global instructions and editor servers unless you pass `--yes`; `--yes` adds missing servers but never replaces a different one. Restart an app after adding its server. In a terminal, `init` then offers the prompt-box hooks: recall mode, manual saving, and which of Claude Code, Codex and OpenCode get them (global scope; OpenCode gets manual commands). That wizard does not run without a terminal or with `--yes`.

```mermaid
flowchart TD
  init["context-eng init"] --> key["OS keychain"]
  init --> project["AGENTS.md and CLAUDE.md, only if they exist"]
  init --> pick["select installed apps"]
  pick --> codexRules["~/.codex/AGENTS.md"]
  pick --> cursor["~/.cursor/mcp.json"]
  pick --> claude["~/.claude.json"]
  claude --> claudeRules["~/.claude/CLAUDE.md"]
  pick --> codex["~/.codex/config.toml"]
  pick --> opencode["~/.config/opencode/opencode.json"]
  opencode --> opencodeRules["~/.config/opencode/AGENTS.md (or ~/.claude/CLAUDE.md)"]
```



You do not start the server yourself. Cursor, Claude Code, Codex, or OpenCode runs `context-eng mcp`. With no `--project`, the server finds the project on the first call that needs one: the app's only workspace root, else the git repository it was started in, never your home folder. See [Server and environment](#server-and-environment).

### Project and global

Two different splits:


|              | Project                                      | Global                                           |
| ------------ | -------------------------------------------- | ------------------------------------------------ |
| Memory       | This repo only, under `~/.context/projects/` | Every repo, under `~/.context/global/`           |
| Instructions | Files inside the repo                        | Files in your home directory, used by every repo |


`memory_search` with `filters.scope` `project`, `global`, or `both` chooses the memory side. The files below are the instruction side.

### Files `init` edits

Instruction files (`AGENTS.md`, `CLAUDE.md`, and the rule files below) keep your other text. `init` replaces only the block between `<!-- context-eng:start -->` and `<!-- context-eng:end -->`. The MCP config files are updated in place and keep other servers.


| File                                           | When                                                        | What it does                                                                                                         |
| ---------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| OS keychain `context-eng` / `typesafe-api-key` | Always                                                      | Stores the TypeSafe key for this login                                                                               |
| `<project>/AGENTS.md`                          | Only if that file already exists                            | Tells Codex and OpenCode, in this repo, to use the memory tools                                                      |
| `<project>/CLAUDE.md`                          | Only if that file already exists                            | Tells Claude Code, in this repo, to use the memory tools                                                             |
| `~/.codex/AGENTS.md`                           | Terminal or `--yes`                                         | Same instructions for every Codex session                                                                            |
| `~/.claude/CLAUDE.md`                          | Claude server added or already matching, or `--claude-only` | Same instructions for every Claude Code project                                                                      |
| `~/.cursor/mcp.json`                           | Cursor selected                                             | Starts the server for every Cursor project. No `--project`                                                           |
| `~/.claude.json`                               | Claude selected                                             | Same for every Claude Code project. This is the file `claude mcp add --scope user` writes                            |
| `~/.codex/config.toml`                         | Codex selected                                              | Adds `[mcp_servers.context-eng]` only. Codex may later add `[mcp_servers.context-eng.tools.*]` approval lines itself |
| `~/.config/opencode/opencode.json`             | OpenCode selected                                           | Adds a `local` server. See [OpenCode](#opencode) for which config shape is written                                    |
| `~/.config/opencode/AGENTS.md`                 | OpenCode server added or already matching, or `--opencode-only` | Same instructions for every OpenCode session. Written to `~/.claude/CLAUDE.md` instead while OpenCode falls back to it |


`<project>` is `--project`, or the current directory when you omit it. It must already exist. Running `init` from `~` uses your home directory as `<project>`. It does not create `~/AGENTS.md` or `~/CLAUDE.md` when those files are absent. Claude's user-level MCP server is in `~/.claude.json`; `init` does not create a project `.mcp.json`.

### One app, or only the instruction files

These skip the key prompt and the MCP server write. They only update instruction files.

```bash
context-eng init --codex-only
context-eng init --opencode-only
context-eng init --cursor-only --scope global
context-eng init --cursor-only --project /path/to/repo
context-eng init --claude-only --scope both --project /path/to/repo
```


| Command         | Global file                              | Project file                                     |
| --------------- | ---------------------------------------- | ------------------------------------------------ |
| `--codex-only`  | `~/.codex/AGENTS.md`                     | none                                             |
| `--cursor-only` | `~/.cursor/rules/context-eng-memory.mdc` | `<project>/.cursor/rules/context-eng-memory.mdc` |
| `--claude-only` | `~/.claude/CLAUDE.md`                    | `<project>/.claude/rules/context-eng-memory.md`  |
| `--opencode-only` | `~/.config/opencode/AGENTS.md`, or `~/.claude/CLAUDE.md` while OpenCode falls back to it | none |


`--scope` is `global`, `project`, or `both`. With no `--project`, scope defaults to `global`. With `--project` and no `--scope`, scope defaults to `project`. `project` and `both` need `--project`.

`context-eng mcp` reads the keychain key when `TYPESAFE_API_KEY` is unset. Set `TYPESAFE_API_KEY` to override it. Set it empty to force local FTS5 search. `CONTEXT_ENG_HOME` overrides the default `~/.context` storage root.

## Recall from the agent prompt box

Prompt-box recall supports local Codex and Claude Code on macOS and Linux. OpenCode gets a manual, model-driven `/recall` command instead ([OpenCode](#opencode)). A `UserPromptSubmit` command hook fetches memories before the model processes the prompt. It calls the existing memory engine directly, so the model does not need to choose `memory_search` or run a terminal command.

After publishing a release that includes these integrations, install a durable copy and configure recall:

```sh
npm install -g context-eng@latest
context-eng init --recall manual
```

Setup selects detected Claude, Codex, and OpenCode hosts. Use `--harness claude`, `--harness codex`, or `--harness opencode` to target one directly. OpenCode gets a manual command rather than a hook; see [OpenCode](#opencode). This recall-only setup does not configure MCP or prompt for a key; ordinary `context-eng init` still handles MCP and the optional key. Temporary `npx`/`pnpm dlx` runtimes are rejected for hook installation because their cached files can disappear. A stable source checkout also works for development.

Restart the selected host after installation. Codex requires review and trust of the hook using `/hooks`; project-local Codex hooks also require trusting the project. Then invoke recall from the prompt box:

```text
Claude Code: /recall Fix login
Codex:       $recall Fix login
```

Codex also offers recall through its skill picker. The command displays fetched memories with their category, project, and update date, then waits. It does not start the task described by the query. If the hook is missing, the skill reports the setup problem instead of quietly falling back to model-driven retrieval.

To fetch memories before every prompt while keeping manual recall available:

```sh
context-eng init --recall automatic
```

Automatic recall adds context quietly, including an empty/error status to avoid a second lookup. It attempts semantic evaluation with a 1.5-second request deadline, falls back to local retrieval on failure, returns at most five whole memories within an approximate 1800-token budget for the exact `additionalContext` text supplied to the model, and has a five-second host timeout. The outer hook JSON is only transport and does not consume this budget. The existing MCP relevance timeout is unchanged. With a configured relevance key, automatic mode sends each prompt and candidate memory text to that service. Add `--local` during setup to skip the keychain and external service.

Disable our integration with `context-eng init --recall off`. Setup preserves unrelated settings, hooks, and skills. Before it changes the recall files, it records their contents and permissions; if a later file write or removal fails, it restores completed changes in reverse order. If another process changed a completed file first, setup preserves that newer content and reports the remaining partial change instead of overwriting it. Rollback also checks symbolic-link targets: if a link was redirected, it leaves the link and its new target untouched and reports the remaining partial change, even when the target contains identical text. A conflicting user-owned recall skill or malformed config is left unchanged. Repeating setup updates the owned handler without adding another one. Do not install both project and global recall for the same host; setup checks the current project's opposite scope and refuses a duplicate.

Global setup writes these files:

| Host | Hook configuration | Skill |
| --- | --- | --- |
| Claude Code | `~/.claude/settings.json` | `~/.claude/skills/recall/SKILL.md` |
| Codex | `~/.codex/hooks.json` | `~/.agents/skills/recall/SKILL.md` and `agents/openai.yaml` |

Use `--scope project --project /path/to/repo` for project setup. It writes `.claude/settings.local.json` or `.codex/hooks.json` and the corresponding skill directory inside that project. Project hooks bind to that root even from nested working directories. Global hooks use the event's current directory; use project setup when a nested directory should share the repository root's memory. Disabling uses the same scope/project flags as installation. Keep one installation scope per host across your projects.

### OpenCode

`context-eng init` detects OpenCode (`opencode` on PATH, `~/.config/opencode`, or `~/.opencode`) and adds a `local` MCP server to `~/.config/opencode/opencode.json`. If that file is missing and `opencode.jsonc` exists, it edits `opencode.jsonc` instead. `$XDG_CONFIG_HOME/opencode` is used when `XDG_CONFIG_HOME` is set.

- **Config shape.** If the file already keeps servers under `mcp.servers` (OpenCode V2), the entry goes there. Otherwise it is written as `mcp.context-eng`. OpenCode V1 reads that shape, and V2 still accepts it and migrates it. Either way the entry is `{ "type": "local", "command": [node, cli-entry.js, "mcp"] }`.
- **JSONC files.** `init` does not edit a JSONC file with comments. It reports an error and leaves the file unchanged, so add the entry by hand.
- **Tool names.** OpenCode names the tools `context-eng_memory_search`, `context-eng_memory_create`, and so on.

OpenCode's global rules file is `~/.config/opencode/AGENTS.md`. While that file does not exist, OpenCode reads `~/.claude/CLAUDE.md` instead. Creating `AGENTS.md` would hide those instructions, so in that case `init` writes the memory pointer into `~/.claude/CLAUDE.md`. Set `OPENCODE_DISABLE_CLAUDE_CODE=1` or `OPENCODE_DISABLE_CLAUDE_CODE_PROMPT=1` to turn that fallback off; `init` then creates `AGENTS.md`. Claude Code reads that same file, so it sees the pointer too. If you create `~/.config/opencode/AGENTS.md` later, OpenCode stops reading `~/.claude/CLAUDE.md`; `context-eng doctor` warns about this, and `context-eng init --opencode-only` writes the pointer into the new file.

OpenCode has no shell prompt hook, so recall and postsession are installed as [custom commands](https://opencode.ai/docs/commands/) instead:

```sh
context-eng init --recall manual --harness opencode
context-eng init --postsession manual --harness opencode
```

| Scope | Files |
| --- | --- |
| global (default) | `~/.config/opencode/commands/recall.md` and `postsession.md` |
| `--scope project --project <path>` | `<path>/.opencode/commands/recall.md` and `postsession.md` |

- **Model-driven recall.** Restart OpenCode, then type `/recall Fix login` or `/postsession`. `/recall` asks the model to call `memory_search` once, show the results, and wait. Unlike the Claude and Codex hooks, the model runs the search itself, so the MCP server must be connected.
- **Manual only.** There is no automatic mode: `--recall automatic --harness opencode` is an error. When OpenCode is only auto-detected next to Claude or Codex, it gets manual `/recall`. `--local` does not apply, because the MCP server handles relevance filtering.
- **No runtime needed.** The commands contain no runtime paths, so they also work from `npx`.
- **Ownership.** A command file that context-eng did not write is never overwritten. `--recall off` and `--postsession off` remove only context-eng's own files.
- **Claude skills also show up.** OpenCode also loads skills from `~/.claude/skills` and `~/.agents/skills`. Recall and postsession skills installed for Claude or Codex therefore appear in OpenCode as `@recall` and `@postsession`. The commands above are the OpenCode way to use them.

Cursor's documented `beforeSubmitPrompt` hook cannot add memory context, so recall setup does not install a Cursor adapter. Remote/cloud hosts need the runtime and memory data in their own execution environment; installing locally does not deploy them there. Rerun setup after moving the checkout or changing the installed Node path.

### Test an unpublished checkout

For an existing throwaway project directory, install directly from this checkout without publishing or building:

```sh
node --import tsx src/cli-entry.ts init --recall manual --harness claude --scope project --project /path/to/test-project --local
node --import tsx src/cli-entry.ts init --recall manual --harness codex --scope project --project /path/to/test-project --local
```

Use the commands in each real host's prompt box with a topic already stored for that test project. Check hook delivery in the host's hook/debug view and verify the first response has the memory without a `memory_search` call. Switch to automatic mode and submit two different topics in succession to verify recall runs before both prompts. Finally disable the project integration and check unrelated hooks remain.

To configure recall and manual saving for this checkout in Codex, run these commands from the repository root:

```sh
node --import tsx src/cli-entry.ts init --recall automatic --harness codex --scope project --project . --local
node --import tsx src/cli-entry.ts init --postsession manual --harness codex --scope project --project .
```

This creates `.codex/hooks.json` with `UserPromptSubmit` for recall and installs `.agents/skills/recall/` and `.agents/skills/postsession/`. Manual postsession has no hook. Its setup removes any legacy context-eng Stop handler in the selected scope, while preserving recall and unrelated Stop handlers. Recall's generated hook uses absolute paths to the local Node executable and checkout. Postsession uses the working model and requires connected, permitted context-eng memory tools.

1. Restart Codex or reopen the project. Open `/hooks` and review/trust the recall hook. Project hooks also require project trust.
2. In this project, use the memory tools to save one known note, such as `The project test colour is violet.`, and confirm it is searchable. A fact mentioned only in chat is not yet a saved context-eng memory.
3. Open a fresh chat in the same project and type `$recall test colour`. The saved note should appear with its metadata, and the agent should wait. There should be no `memory_search` call before that first reply.
4. Open another fresh chat and ask `What is the project test colour?`. Automatic recall should supply the note before the first answer, without a model-triggered search for that answer.
5. In an isolated test project/store, establish one new durable fact and explicitly invoke `$postsession`. Inspect the actual create/promote results, then retrieve the fact in a fresh chat or independent lookup. Check a duplicate and a conversation with no useful learning: both should report `Nothing new worth saving`. Disconnect the tools and check `Could not save` names the missing tool. A staged note whose promotion fails must be reported as still in staging and not searchable by normal recall. An ordinary prompt must not start a saving pass. Text assertions in automated tests do not prove these live model behaviours.

For Claude Code, replace `--harness codex` with `--harness claude` in the two setup commands, restart Claude Code, and use `/recall test colour` in its prompt box. Claude project setup uses `.claude/settings.local.json` and `.claude/skills/recall/SKILL.md`.

To remove this project's hooks, use the same host, scope, and project flags with `--recall off` and `--postsession off`.

The focused automated checks use temporary homes/projects and do not install into your live host configuration:

```sh
npm run typecheck:test
npm test -- test/hooks.test.ts test/hook-install.test.ts test/engine.test.ts test/recall.test.ts test/mcp.test.ts
```

## Save a learning manually

After configuring the memory tools with `init` above, enable the postsession skill for your project. Replace `/path/to/repo` with your project's absolute path.

With a global installation:

```sh
context-eng init --postsession manual --harness codex --scope project --project /path/to/repo
```

Or use `npx` without a global installation:

```sh
npx context-eng@latest init --postsession manual --harness codex --scope project --project /path/to/repo
```

This command installs the manual saving skill only; it does not configure the memory tools. It works through `npx` because the skill uses the host's current model and connected tools, with no persistent hook command pointing into the temporary package cache.

Restart Codex, then type `$postsession` or select the postsession skill. In Claude Code, install with `--harness claude`, restart, and type `/postsession`. In OpenCode, install with `--harness opencode`, restart, and type `/postsession` (see [OpenCode](#opencode)). Native skill invocation uses the current conversation and model. It does not read transcripts or call another model. Ordinary prompts do not invoke it. Codex uses `policy.allow_implicit_invocation: false` in `agents/openai.yaml`; Claude uses `disable-model-invocation: true` in `SKILL.md` ([Codex documentation](https://learn.chatgpt.com/docs/build-skills), [Claude documentation](https://code.claude.com/docs/en/skills)).

Project setup writes `.agents/skills/postsession/SKILL.md` and `agents/openai.yaml` for Codex, or `.claude/skills/postsession/SKILL.md` for Claude. Project skills derive the absolute project root from that installed skill's location, including when invoked from nested directories; they contain no machine-specific root. `--scope global` installs under your home instead; the skill must resolve the current project's root before writing. Skill-only setup adds no UserPromptSubmit or Stop handler and needs no hook trust approval. Restarting also reloads any removed Stop handler; recall retains its own hook trust requirements.

The skill considers at most one useful new claim, skips duplicates, secrets, guesses and temporary progress, and respects more specific no-saving or scope restrictions. It defaults to project memory. It searches narrowly for duplicates when needed and uses an existing category. Results are brief:

- `Saved: <claim>` means the tool confirmed the note is searchable.
- `Nothing new worth saving` means no suitable new claim was found or it was already stored.
- `Could not save: <reason>` names a missing tool, denied permission, unclear binding or failed write. If creation succeeded but promotion failed, it says the note remains in staging and normal recall cannot find it.

The host needs connected and permitted context-eng memory tools, including `memory_create` and `memory_promote` when promotion is required. Ordinary `context-eng init` configures MCP if needed. Missing tools are reported; the skill never bypasses them by writing database files. This is a model-guided workflow: a local skill file alone does not prove the running host loaded it or saved anything.

### Migrate from 0.1.2

After updating the package, run the manual setup command above with the **same host, scope and project flags** as your old postsession installation. It installs the owned manual skill and removes only that installation's legacy context-eng Stop handler. The old `--postsession on` spelling remains a deprecated alias for `manual`. Old Stop commands against the updated executable return `{}` and cannot block an answer. An old executable still needs updating or its hook needs deliberate migration. Setup never migrates other hosts/scopes or runs automatically at package startup.

Use `--postsession off` with the same flags to remove the owned skill and any legacy owned Stop handler. User-owned conflicting skills, recall, other Stop handlers and unrelated settings are preserved. Malformed hook configuration is left unchanged. Migration uses the same snapshots and rollback protection as recall: on failure it restores the prior contents of completed file changes and removes files newly created by that attempt. Concurrent edits or redirected symbolic links are preserved and reported as rollback conflicts.

For source-checkout setup, use `node --import tsx src/cli-entry.ts init --postsession manual` with the same flags. The focused automated checks are:

```sh
npm run typecheck:test
npm test -- test/cli.test.ts test/postsession.test.ts test/hook-install.test.ts test/hooks.test.ts test/recall.test.ts
npm run lint
```

These checks cover installation, migration, rollback, legacy compatibility and instruction/metadata contracts. A real Codex/Claude create → promote → independent retrieval flow still requires the isolated live-host check described above; unit tests cannot prove model judgement or tool execution.

## Reframe a prompt before you send it

`prompt-reframe` is a skill that rewrites a rough prompt using expert terms. It adds a `Goal: … Done when: …` line you can check, and asks up to three questions first when the prompt is unclear. The **`prompt-enhance`** hook makes it a manual step: start a prompt with the skill's command and you get the rewritten prompt back. Nothing in your draft is run. Every other prompt passes through unchanged.

| Host | Type this | What `init` installs |
|---|---|---|
| Claude Code | `/prompt-reframe <rough prompt>` | `prompt-enhance` `UserPromptSubmit` hook + `.claude/skills/prompt-reframe/SKILL.md` |
| Codex | `$prompt-reframe <rough prompt>` | `prompt-enhance` `UserPromptSubmit` hook + `.agents/skills/prompt-reframe/` (trust the hook in `/hooks`) |
| OpenCode | `/prompt-reframe <rough prompt>` | `prompt-reframe.md` command (OpenCode has no prompt hook) |

Install it for every detected host, or name one host:

```bash
context-eng init --prompt-reframe manual
```

```bash
context-eng init --prompt-reframe manual --harness claude --scope project --project /path/to/repo
```

Restart the host afterwards. The interactive `context-eng init` wizard also offers it, by name and with a one-line description. Remove it with `--prompt-reframe off` and the same host, scope and project flags.

- **Ownership.** Setup never overwrites a `prompt-reframe` skill or command that context-eng did not write. If you have your own copy, move it aside first, or keep using it without the hook.
- **One scope per host.** Setup refuses to install the hook in a scope when the other scope already has it, because the draft would then be reframed twice.
- **Plugin users** already have the skill as `/context-eng:prompt-reframe`. The hook answers only to `/prompt-reframe`, which `init` installs.
- **No data leaves your machine.** The hook reads only the prompt you typed. It makes no network calls and keeps no files.

## Recall memories from a terminal

Use `recall` before starting work in any agent. Enter the task you are about to give it, review the printed memories, and paste the useful context into your prompt. This command calls the memory engine directly; an agent does not need to choose an MCP tool.

```sh
context-eng recall --project /path/to/repo --query "Fix login"
```

From this source checkout, run the same command without building:

```sh
node --import tsx src/cli-entry.ts recall --project . --query "Fix login"
```

By default, `recall` searches promoted project and global memories. With no `--project`, it uses `CONTEXT_ENG_PROJECT` or the current directory. Pass the repository root explicitly when running from a subdirectory. `--scope project` or `--scope global` narrows the search; global-only recall does not bind a project. `--limit 5` lowers the maximum number of returned memories, within the existing 4000-token budget.

It uses the same semantic relevance check and local fallback as `memory_search`. `--local` skips the keychain and external service and uses local word matching only. The semantic service can take up to its 10-second request deadline before falling back. Printed memories include their update date, category, and project.

Standard output contains the memory context. Warnings and errors go to standard error. No matches is a successful result with a `no matching memory.` message; invalid inputs and retrieval failures exit with status 1. The command does not create or edit memory claims, but opening the engine can initialise storage, migrate older databases, and refresh maps as usual.

The terminal command itself does not install hooks. Use the prompt-box setup above for automatic or explicit in-agent recall. A session-start hook has no task query; task-specific recall runs on prompt submission.

## Search behavior

`memory_search` can omit categories to search every category available in the selected scope. Supplying one to four categories narrows the search. Filters are applied before retrieval:

- An MCP server started without `--project` binds a project on the first call that reads project memory (see [Server and environment](#server-and-environment)). If it finds none, project and both-scope calls return `PROJECT_NOT_BOUND` until a call passes `projectPath` or you call `memory_bind`. Global-only search, create, map and category calls always work; the id-based tools (edit, promote, demote, delete) need a bound project, because an id may live in either scope.
- With `TYPESAFE_API_KEY`, searches with at most 60 eligible rows and 12,000 eligible tokens send every row to Jev. Larger searches merge FTS5 matches, exact hint-label matches, one conservative typo retry, and priority fill; Jev evaluates the first 90 in batches of 30.
- Optional `hints.topics`, `hints.tags`, `hints.links`, and `hints.categories` boost candidate selection but never act as hard filters. Exact label matches are preserved in the local fallback.
- Without the key, or when Jev fails or exceeds its 10-second request deadline (`DEFAULT_JEV_TIMEOUT_MS`, locked), the tool uses local lexical and exact-label retrieval.
- At most 50 relevant contexts and approximately 4000 tokens are returned after a short retrieval mode/count line.

For a search, Jev receives only the agent prompt and an array of memory-content strings; category, scope, importance, IDs, and other memory metadata stay local.

```mermaid
sequenceDiagram
  participant You
  participant agent
  participant MCP as memory_search
  participant SQLite
  participant Jev

  You->>agent: task
  agent->>MCP: query + categories + filters + hints
  MCP->>SQLite: filtered candidates
  SQLite-->>MCP: eligible contexts
  MCP->>Jev: prompt + content strings
  Jev-->>MCP: probability 0 to 1
  MCP-->>agent: notes over 0.5
  agent-->>You: answer using that text
```



```mermaid
flowchart TD
  search[memory_search] --> filters[apply filters]
  filters --> size{rows ≤ 60 and tokens ≤ 12000?}
  size -->|yes| all[all eligible rows]
  size -->|no| rank[FTS + exact labels + typo retry + fill]
  all --> jev{Jev available?}
  rank --> jev
  jev -->|no or fail| fts[local lexical + exact labels]
  jev -->|yes| cap{candidates > 90?}
  cap -->|no| batch[Jev all in batches of 30]
  cap -->|yes| first[Jev first 90 in batches of 30]
  batch --> gate[Jev keeps over 0.5]
  first --> gate
  gate -->|hits| out[up to 50 notes / ~4000 tokens]
  gate -->|empty| none[no matching memory.]
  first -->|hits remain| msg[append too-large message]
  msg --> out
  fts --> out
```





## From a checkout

```bash
npm install
npm run init
```

`npm run init` builds `dist/` and runs it, so every app starts this checkout's `node` + `dist/cli-entry.js` by absolute path. Rerun it after pulling changes. Running `init` through `tsx` instead writes `npx -y context-eng mcp`, which runs the npm registry copy (or, inside a folder named `context-eng`, that folder's code).

Run from a temporary `npx` or `pnpm dlx` cache (or on Windows), `init` writes `npx -y context-eng mcp` (or `pnpm dlx context-eng mcp` when there is no `npx`), prints why, and skips the hook wizard. Install globally and rerun `context-eng init` to get the absolute `node` + `dist/cli-entry.js` launch; rerun it after switching Node versions. Global configs omit `--project`.

## Server and environment

`context-eng mcp` reads the TypeSafe key from the OS keychain. `TYPESAFE_API_KEY` overrides the keychain; an empty value forces local FTS5 search:

```bash
node dist/cli-entry.js mcp --project /path/to/repo
TYPESAFE_API_KEY= node dist/cli-entry.js mcp --project /path/to/repo
```

### One statement per memory

`memory_create` and `memory_edit` treat a new text by its estimated size:

| Size | What happens |
| --- | --- |
| up to 250 tokens | Saved. Jev is not asked. |
| 251 to 800 tokens | Jev is asked whether it is one statement. Yes saves it; no returns `NOT_ONE_STATEMENT`. |
| over 800 tokens | Refused with `TOO_LONG`. |

With no TypeSafe key, or when Jev is offline or fails, only the 800-token limit applies. The check sends the memory text and nothing else. To turn it off, set `CONTEXT_ENG_STATEMENT_CHECK=off` in the server's `env` (`environment` in OpenCode) in your app's MCP config, then restart the app:

```json
"env": { "CONTEXT_ENG_STATEMENT_CHECK": "off" }
```

`init` keeps this setting when you run it again. Any value other than `on` or `off` stops the server with an error.

Which project the server uses:

1. With `--project`, it starts bound to that folder.
2. Without it, the first call that reads project memory binds one: the app's only `file://` MCP root, else the git top-level of the server's working directory. The home folder is never bound this way.
3. A call's `projectPath`, or `memory_bind`, switches projects at any time.

If nothing is found, project calls return `PROJECT_NOT_BOUND`; global-only calls always work. The reason is logged to stderr as `[context-eng] auto-bind: …`.

The CLI commands (`init`, `recall`, `doctor`) use `--project`, then `CONTEXT_ENG_PROJECT`, then the current directory. `CONTEXT_ENG_HOME` moves the storage root from `~/.context`.

## Memory search

`query` is required; every other field is optional. Pass `projectPath` only to search a project other than the bound one.

```json
{
  "projectPath": "/path/to/repo",
  "query": "fix the image export memory leak",
  "categories": ["mistake", "decision"],
  "filters": {
    "scope": "both",
    "minImportance": 0.6,
    "subject": "canvas export",
    "topics": { "values": ["browser memory"], "match": "any" },
    "tags": { "values": ["blob-url"], "match": "all" },
    "links": { "values": ["cli.ts"], "match": "any" },
    "time": { "field": "updated", "preset": "this_month" }
  },
  "hints": {
    "topics": ["browser memory"],
    "tags": ["blob-url"],
    "links": ["cli.ts"],
    "categories": ["mistake"]
  },
  "sort": { "by": "relevance", "order": "desc" },
  "limit": 50
}
```

Omit `categories` to search every category in the selected scope.

Time supports `this_week` (Monday to now), `this_month`, or inclusive ISO-8601 `from`/`to` ranges. Filter topics, tags, and links support `any` or `all` and remove non-matches. Hint topics, tags, links, and categories only influence candidate ordering. Links are opaque cross-references rather than URLs specifically: at most ten values, each at most 64 characters.

## Tools


| Tool | Contract |
|---|---|
| `memory_search` | `query` is required; every other field is optional. Hints boost results but never filter them out. |
| `memory_create` | `scope` defaults to `project` (`global` saves for every repository). Creates a missing custom category on first write; a near-duplicate name needs a second call with `confirmNewCategory: true`. Built-in durable categories auto-promote; custom categories start in staging. |
| `memory_list_categories` | Lists global category names, plus project names once a project is bound. |
| `memory_edit` | Needs `id`; `currentCategory` is optional. A new `category` moves the row between category databases (a near-duplicate destination needs `confirmNewCategory: true`). |
| `memory_map` | Lists categories, counts, staging, aligned `lines_ids`, and map paths. Accepts `scope` (`both`, `global`, or `project`) and `projectPath`. |
| `memory_bind` | Switches to another project. Needed only when you change repositories or a call returns `PROJECT_NOT_BOUND`. |
| `memory_promote` | Needs `id` (or `line`); `category` is optional. Moves a staging memory into search. |
| `memory_demote` | Needs `id` (or `line`); `category` is optional. Moves a searchable memory to staging. |
| `memory_delete` | Needs `id` (or `line`); `category` is optional. Deletes staging rows only. |

## Data layout and migration

```text
~/.context/
  global/
    catalog.db
    categories/<slug>-<hash>.db
  projects/<project-key>/
    catalog.db
    categories/<slug>-<hash>.db
    map.md
    map.json
```

On first open, existing single-database memories are copied into staged category databases, validated, activated, and marked migrated. IDs, timestamps, tags, importance, active state, and staging state are preserved; the legacy database is not deleted.

Category names are Unicode-normalized and case-insensitive for lookup. Safe slug-and-hash filenames prevent a category name from becoming a filesystem path. If at least 80% of a new name matches a built-in or same-scope registered category after separators are removed, `memory_create` or a category-changing `memory_edit` returns `NEAR_CATEGORY` without writing. Separator-only variants such as `batch-probe` and `batch_probe` are also treated as matches. The agent can use the suggested category or make a second call with `confirmNewCategory: true`. Built-in categories keep their existing auto-promotion behavior; custom categories have no rename or delete lifecycle in this version.

## Plugin

[`plugins/context-eng/`](plugins/context-eng/README.md) is one plugin folder for Claude Code, Codex, Cursor, Antigravity, and OpenCode. It ships the MCP server (through `scripts/mcp.mjs`, which prefers your global install and falls back to `npx`), the always-on memory instructions, and the `recall`, `postsession`, `context-memory`, and `prompt-reframe` skills. The repo root holds its marketplaces: `.claude-plugin/marketplace.json` (Claude Code), `.agents/plugins/marketplace.json` (Codex), and `.cursor-plugin/marketplace.json` (Cursor).

Use the plugin **or** `context-eng init`'s MCP setup for an app, not both, or the agent sees every memory tool twice. Install steps: [INSTALL.md](INSTALL.md).

```bash
npm run validate:plugins
```

checks every manifest, MCP config, hook, skill, rule, and version, and runs `claude plugin validate` / `agy plugin validate` when installed. To try the plugin from a checkout without installing it: `claude --plugin-dir plugins/context-eng`.

## Prompt files

The same prompt text lives in several files, one per host. `scripts/sync-prompts.mjs` keeps each shared piece identical:

| Shared text | Files |
|---|---|
| Instructions block (`<!-- context-eng:start -->` … `end`) | `system_prompts/AGENTS.md` (what `init` writes), `system_prompts/CLAUDE.md`, root `AGENTS.md` and `CLAUDE.md`, `.cursor/rules/context-eng-memory.mdc`, `plugins/context-eng/rules/AGENTS.md` and `context-eng.mdc` |
| Repository rules (whole file) | root `AGENTS.md` and `CLAUDE.md` |
| Recall (`<!-- sync:recall-intro -->`, `<!-- sync:recall-show -->` regions) | `system_prompts/recall/{claude,codex}/SKILL.md`, `system_prompts/recall/opencode/recall.md`, the plugin's, `.agents/` and `.claude/` recall skills |
| Postsession instructions | `system_prompts/postsession.md` and the `<!-- sync:postsession -->` region of the plugin's, `.agents/` and `.claude/` postsession skills |
| Postsession host templates | the bodies of `system_prompts/postsession/{claude,codex,opencode}/` |
| Prompt-reframe skill (`<!-- sync:prompt-reframe -->` region) | `system_prompts/prompt-reframe/{claude,codex}/SKILL.md`, `system_prompts/prompt-reframe/opencode/prompt-reframe.md`, the plugin's `skills/prompt-reframe/SKILL.md` |
| Memory tool contract | `system_prompts/rules.md` and the plugin's `skills/context-memory/references/rules.md` |
| Memory skill | `.agent/SKILL.md` and the plugin's `skills/context-memory/SKILL.md` |

Edit **any one** copy and commit. The pre-commit hook (`.githooks/pre-commit`, enabled by `npm install` through the `prepare` script) finds the copy you changed, writes its text into every other copy, stages them, and then validates the plugin. Text outside the shared part, such as frontmatter or host-specific steps, is left alone.

```bash
npm run sync:prompts                                   # sync now, without committing
npm run check:prompts                                  # report drift only (exit 1 if any)
node scripts/sync-prompts.mjs --from CLAUDE.md         # force one file as the source
```

If two copies were edited differently, or a copy has unstaged edits, the hook stops and says which files to fix.

## Checks

```bash
npm run check
```

It runs, in order: `typecheck`, `typecheck:test`, `lint` (type-aware ESLint over `src`, `test` and `scripts`), `test`, `check:prompts`, and `validate:plugins`.

## Release

```sh
npm run release              # patch bump, e.g. 0.1.5 -> 0.1.6
npm run release -- minor     # or major, or an exact version like 0.2.0
```

`scripts/release.sh` stops at the first failure. In order, it:

1. Checks the npm login and the `master` branch, and asks before including uncommitted changes.
2. Runs `npm ci`, lint, both typechecks, and the tests.
3. Bumps the version in `package.json`, `package-lock.json`, the plugin manifests, and the Claude Code marketplace entry, checks the plugin, builds, and shows the package contents.
4. Asks for confirmation, then commits `Release <version>`, tags `v<version>`, runs `npm publish`, and pushes the commit and tag.
5. Installs the new version on this machine (the same steps as `npm run update-device`).

`release.sh` publishes only to npmjs.org. To mirror a release to GitHub Packages, build the tagged version and publish it under the scoped name. You need a `gh` token with `write:packages` (`gh auth refresh -s write:packages`):

```sh
git worktree add --detach ../ce-ghpkg v<version> && cd ../ce-ghpkg
npm ci --ignore-scripts && npm run build
npm pkg set name=@mayank-devac/context-eng publishConfig.registry=https://npm.pkg.github.com
npm publish --ignore-scripts \
  --//npm.pkg.github.com/:_authToken="$(gh auth token)"
cd - && git worktree remove --force ../ce-ghpkg
```

## Related docs

- [INSTALL.md](INSTALL.md): install steps for every app, plus the procedure agents follow
- [CONTRIBUTING.md](CONTRIBUTING.md): dev setup, checks, code rules and common traps for contributors
- [Plugin README](plugins/context-eng/README.md): what the plugin gives each app and how to test it
- [Memory tool rules](system_prompts/rules.md): agent contract for bind, search, write, promote, and delete

