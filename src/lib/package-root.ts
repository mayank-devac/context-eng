import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The installed package's root folder (the one holding package.json and
 * system_prompts/). This file sits at src/lib/ under tsx and dist/lib/ once
 * built, so the root is two folders up in both cases. Resolve every shipped
 * asset through here so moving a module cannot break a template path.
 */
export function packageRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
}

/** Absolute path of a file under system_prompts/. */
export function promptPath(...parts: string[]): string {
  return path.join(packageRoot(), "system_prompts", ...parts);
}

/** The text of a file under system_prompts/. */
export function readPrompt(...parts: string[]): string {
  return readFileSync(promptPath(...parts), "utf8");
}
