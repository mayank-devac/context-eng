#!/usr/bin/env node
// Points git at .githooks/ so the pre-commit prompt sync runs. Runs from the npm `prepare`
// script. Does nothing outside a git checkout of this repo (for example an npm tarball) or
// when the user already chose a different hooks folder.
import { existsSync } from "node:fs";
import path from "node:path";
import { REPO, git } from "./repo.mjs";

const inThisCheckout = existsSync(path.join(REPO, ".githooks", "pre-commit")) &&
  git(["rev-parse", "--show-toplevel"])?.trim() === REPO;

if (inThisCheckout) {
  const current = git(["config", "--get", "core.hooksPath"])?.trim() ?? "";
  const ours = path.resolve(REPO, current) === path.join(REPO, ".githooks");
  if (current === "") {
    git(["config", "core.hooksPath", ".githooks"]);
  } else if (!ours) {
    console.log(`install-git-hooks: core.hooksPath is already ${current}; left unchanged. Run .githooks/pre-commit from your own hook to keep prompts in sync.`);
  }
}
