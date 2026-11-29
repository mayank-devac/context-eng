import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

/** True only for "file does not exist". Every other read error (EACCES, EISDIR, ...) is real. */
export function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** True when `file` exists and is a directory. */
export function isDirectory(file: string): boolean {
  return statSync(file, { throwIfNoEntry: false })?.isDirectory() === true;
}

/** True when `file` exists and is a regular file. */
export function isFile(file: string): boolean {
  return statSync(file, { throwIfNoEntry: false })?.isFile() === true;
}

/** The file's text, or null when it does not exist. Other read errors are thrown. */
export function readOptional(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return null;
    throw error;
  }
}

/**
 * Writes through a unique temp file and a rename, so readers never see a half
 * written file and two writers never share a temp name. Follows a symlink to
 * its target and keeps the target's permission bits (new files get 0600).
 */
export function writeConfigAtomically(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  let isLink = false;
  try {
    isLink = lstatSync(file).isSymbolicLink();
  } catch (error) {
    if (!isMissingFile(error)) throw error;
  }
  const realFile = isLink
    ? realpathSync(file)
    : path.join(realpathSync(path.dirname(file)), path.basename(file));
  const mode = existsSync(realFile) ? statSync(realFile).mode & 0o777 : 0o600;
  const temp = path.join(path.dirname(realFile), `.${path.basename(realFile)}.${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, content, { encoding: "utf8", flag: "wx", mode });
    chmodSync(temp, mode);
    renameSync(temp, realFile);
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}
