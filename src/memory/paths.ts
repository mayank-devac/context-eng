import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDirectory } from "../lib/fs.js";

const HOME_ENV = "CONTEXT_ENG_HOME";
const PROJECT_ENV = "CONTEXT_ENG_PROJECT";

export function contextHome(): string {
  const override = process.env[HOME_ENV];
  if (override && override.trim().length > 0) return path.resolve(override);
  return path.join(os.homedir(), ".context");
}

export function resolveProjectPath(explicit?: string): string {
  const candidate = explicit ?? process.env[PROJECT_ENV] ?? process.cwd();
  const abs = path.resolve(candidate);
  try {
    return realpathSync(abs);
  } catch {
    // Unresolvable (missing, not a folder, no access): keep the path; callers check it is a directory.
    return abs;
  }
}

/** Resolves `project` (or CONTEXT_ENG_PROJECT, or the working directory) and checks it is a directory. */
export function existingDirectory(
  project: string | undefined,
  message = (resolved: string) => `project path must be an existing directory: ${resolved}`,
): string {
  const resolved = resolveProjectPath(project);
  if (isDirectory(resolved)) return resolved;
  throw new Error(message(resolved));
}

export function projectKey(resolvedPath: string): string {
  const base = path.basename(resolvedPath) || "root";
  const slug = safeSlug(base);
  const hash = createHash("sha1").update(resolvedPath).digest("hex").slice(0, 10);
  return `${slug}-${hash}`;
}

export function categoryFileName(canonical: string): string {
  const slug = safeSlug(canonical);
  const hash = createHash("sha256").update(canonical).digest("hex").slice(0, 12);
  return `${slug}-${hash}.db`;
}

function safeSlug(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "category"
  );
}

export type GlobalLayout = ReturnType<typeof globalLayoutFor>;
export type Layout = ReturnType<typeof layoutFor>;

export function globalLayoutFor(home = contextHome()) {
  const globalDir = path.join(home, "global");
  return {
    home,
    /** Legacy v1 file, kept as a migration source and recovery copy. */
    globalDb: path.join(home, "global.db"),
    globalCatalogDb: path.join(globalDir, "catalog.db"),
    globalCategoriesDir: path.join(globalDir, "categories"),
    globalMapMd: path.join(home, "map.md"),
    globalMapJson: path.join(home, "map.json"),
  };
}

export function layoutFor(projectPath: string, home = contextHome()) {
  const key = projectKey(projectPath);
  const projectDir = path.join(home, "projects", key);
  return {
    ...globalLayoutFor(home),
    projectPath,
    projectKey: key,
    /** Legacy v1 file, kept as a migration source and recovery copy. */
    projectDb: path.join(projectDir, "memory.db"),
    projectDir,
    projectCatalogDb: path.join(projectDir, "catalog.db"),
    projectCategoriesDir: path.join(projectDir, "categories"),
    projectMapMd: path.join(projectDir, "map.md"),
    projectMapJson: path.join(projectDir, "map.json"),
  };
}
