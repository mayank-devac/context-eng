#!/bin/sh
# One-line installer for context-eng (route B: global npm package + `context-eng init`).
#
#   curl -fsSL https://raw.githubusercontent.com/mayank-devac/context-eng/master/install.sh | sh
#   curl -fsSL https://raw.githubusercontent.com/mayank-devac/context-eng/master/install.sh | sh -s -- --recall manual
#
# Arguments after `--` go to `context-eng init`. Safe to rerun: npm reinstalls
# the latest version and `init` rewrites only the blocks it owns.
#
# POSIX sh on purpose: `| sh` runs dash on many Linux systems, not bash.
set -eu

REGISTRY="https://registry.npmjs.org"
MIN_NODE_MAJOR=20

say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mError: %s\033[0m\n' "$*" >&2; exit 1; }

# Everything sits inside main so a download cut off halfway runs nothing.
main() {
  command -v node >/dev/null 2>&1 || die "Node.js ${MIN_NODE_MAJOR}+ is required. Install it from https://nodejs.org and rerun."
  command -v npm >/dev/null 2>&1 || die "npm was not found next to node. Reinstall Node.js and rerun."

  node_major=$(node -p 'process.versions.node.split(".")[0]')
  [ "$node_major" -ge "$MIN_NODE_MAJOR" ] ||
    die "Node.js ${MIN_NODE_MAJOR}+ is required; found $(node --version). Upgrade Node and rerun."

  say "Installing context-eng from npm"
  npm install -g context-eng@latest --prefer-online --registry "$REGISTRY" ||
    die "npm install failed. If it is a permissions error, use a Node version manager (nvm, fnm) or fix npm's global prefix, then rerun."

  command -v context-eng >/dev/null 2>&1 ||
    die "context-eng installed, but it is not on PATH. Add \"$(npm prefix -g)/bin\" to PATH and run: context-eng init"

  say "Running context-eng init"
  # stdin is the piped script, so give init the terminal for its prompts.
  # `-r /dev/tty` can be true with no controlling terminal (CI), so try opening it.
  if (exec </dev/tty) 2>/dev/null; then
    context-eng init "$@" </dev/tty
  else
    context-eng init "$@"
  fi

  say "Done. Restart Claude Code, Codex, Cursor, or OpenCode, then run: context-eng doctor"
}

main "$@"
