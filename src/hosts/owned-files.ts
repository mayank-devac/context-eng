import { chmodSync, lstatSync, readFileSync, readlinkSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import { errorMessage } from "../lib/errors.js";
import { isDirectory, isMissingFile, readOptional, writeConfigAtomically } from "../lib/fs.js";
import { resolveProjectPath } from "../memory/paths.js";
import type { InstallScope } from "./specs.js";

// The one installer behind recall skills, postsession skills and OpenCode
// commands: it writes or removes files that carry an owner tag, refuses to
// touch files without it, and undoes completed steps when a later one fails.

export interface FileOps {
  write(file: string, content: string): void;
  remove(file: string): void;
  symlink(target: string, file: string): void;
}

/** Where an install goes. `fileOps` is a test-only seam for fault injection. */
export interface ScopeOptions {
  scope: InstallScope;
  home: string;
  projectPath: string;
  fileOps?: Partial<FileOps>;
}

/** `content: null` removes the file. */
interface FileChange { file: string; content: string | null }

export interface OwnedInstall {
  enabled: boolean;
  /** Tag every file of ours contains. */
  owner: string;
  /** Names the files in the conflict message, e.g. "recall skill". */
  what: string;
  /** Names the install in the failure message, e.g. "Recall hook". */
  label: string;
  files: ReadonlyArray<{ file: string; render: () => string }>;
  /** A host config edit: applied after the files when enabling and before removing them, so the host never points at missing files. */
  config?: FileChange | undefined;
}

/** Where a scope's files live. A project scope must be an existing directory. */
export function scopeBase(options: ScopeOptions, what: string): string {
  if (options.scope === "global") return options.home;
  const project = resolveProjectPath(options.projectPath);
  if (!isDirectory(project)) throw new Error(`Project ${what} setup requires an existing project directory`);
  return project;
}

/** Installs (or with enabled false, removes) the owned files. Returns the files changed. */
export function installOwnedFiles(install: OwnedInstall, fileOps?: Partial<FileOps>): string[] {
  const files = install.files.map((item) => ({ ...item, current: readOptional(item.file) }));
  const foreign = files.find(({ current }) => current !== null && !current.includes(install.owner));
  if (foreign !== undefined && install.enabled) throw new Error(`A different ${install.what} owns ${foreign.file}; left unchanged`);
  // One user-owned file makes the whole set theirs: turning it off leaves every file in place.
  const owned = foreign !== undefined ? [] : files.flatMap(({ file, render, current }) => {
    const content = install.enabled ? render() : null;
    return content === current ? [] : [{ file, content }];
  });
  const { config } = install;
  const changes = config === undefined ? owned : install.enabled ? [...owned, config] : [config, ...owned];
  applyChanges(changes, install.label, {
    write: fileOps?.write ?? writeConfigAtomically,
    remove: fileOps?.remove ?? unlinkSync,
    symlink: fileOps?.symlink ?? symlinkSync,
  });
  return changes.map(({ file }) => file);
}

type FileSnapshot =
  | { kind: "missing" }
  | { kind: "file" | "other"; content: string; mode: number }
  | { kind: "symlink"; content: string; mode: number; target: string };

function snapshot(file: string): FileSnapshot {
  try {
    const info = lstatSync(file);
    const content = readFileSync(file, "utf8");
    const mode = statSync(file).mode & 0o777;
    if (info.isSymbolicLink()) return { kind: "symlink", content, mode, target: readlinkSync(file) };
    return { kind: info.isFile() ? "file" : "other", content, mode };
  } catch (error) {
    if (isMissingFile(error)) return { kind: "missing" };
    throw error;
  }
}

/** True while the file still holds what this install wrote over `before`: same text, kind and link target. */
function untouchedSince(now: FileSnapshot, written: string | null, before: FileSnapshot): boolean {
  if (written === null || now.kind === "missing") return written === null && now.kind === "missing";
  const kind = before.kind === "missing" ? "file" : before.kind;
  return now.content === written && now.kind === kind &&
    (now.kind !== "symlink" || (before.kind === "symlink" && now.target === before.target));
}

/** Runs every change or none: on failure it restores completed steps, newest first, unless someone changed them since. */
function applyChanges(changes: readonly FileChange[], label: string, ops: FileOps): void {
  const steps = changes.map((change) => ({ ...change, before: snapshot(change.file) }));
  let done = 0;
  try {
    for (const { file, content } of steps) {
      if (content === null) ops.remove(file);
      else ops.write(file, content);
      done += 1;
    }
  } catch (error) {
    const problems = steps.slice(0, done).reverse().flatMap((step) => restore(step, ops));
    const rollback = problems.length ? ` Rollback: ${problems.join("; ")}` : " Rollback restored completed files.";
    throw new Error(`${label} installation failed (${errorMessage(error)}).${rollback}`, { cause: error });
  }
}

/** Puts one completed step back; returns the problem when it cannot. */
function restore({ file, content, before }: FileChange & { before: FileSnapshot }, ops: FileOps): string[] {
  try {
    const now = snapshot(file);
    if (!untouchedSince(now, content, before)) return [`${file}: rollback conflict; preserved newer content or link target`];
    if (before.kind === "missing") ops.remove(file);
    else if (before.kind === "symlink" && now.kind === "missing") ops.symlink(before.target, file);
    else {
      ops.write(file, before.content);
      chmodSync(file, before.mode);
    }
    return [];
  } catch (error) {
    return [`${file}: rollback failed (${errorMessage(error)})`];
  }
}
