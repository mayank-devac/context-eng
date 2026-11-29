import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readOptional, writeConfigAtomically } from "../../src/lib/fs.js";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ce-fs-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("readOptional", () => {
  it("returns null only for a missing file and throws any other read error", () => {
    const dir = tempDir();
    expect(readOptional(path.join(dir, "missing.json"))).toBeNull();
    expect(() => readOptional(dir)).toThrow(/EISDIR/);
  });
});

describe("writeConfigAtomically", () => {
  it.skipIf(process.platform === "win32")("keeps a config symlink and the target's mode", () => {
    const dir = tempDir();
    const target = path.join(dir, "real", "config.json");
    const link = path.join(dir, ".claude.json");
    mkdirSync(path.dirname(target));
    writeFileSync(target, "old", "utf8");
    chmodSync(target, 0o600);
    symlinkSync(target, link);

    writeConfigAtomically(link, "new");

    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("new");
    expect(statSync(target).mode & 0o777).toBe(0o600);
  });
});
