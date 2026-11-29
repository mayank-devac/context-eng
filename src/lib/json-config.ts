import { errorMessage } from "./errors.js";

// Shared parsing for the JSON config files init and doctor read and edit.

export type JsonObject = Record<string, unknown>;

export function plainObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parses `text` as a JSON object; `label` names the file in both error messages. */
export function parseJsonObject(text: string, label: string): JsonObject {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${label} is invalid JSON (${errorMessage(error)})`, { cause: error });
  }
  if (!plainObject(parsed)) throw new Error(`${label} must be a JSON object`);
  return parsed;
}

// A JSON string (an unterminated one runs to the end), matched first so `//`, `/*` and `,]` inside it stay text.
const STRING = String.raw`"(?:[^"\\]|\\[\s\S])*"?`;
const COMMENT = new RegExp(String.raw`${STRING}|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)`, "g");
const TRAILING_COMMA = new RegExp(String.raw`${STRING}|,(?=\s*[}\]])`, "g");

/**
 * JSONC -> JSON: drops `//` and `/* *\/` comments and trailing commas, leaving
 * strings alone. Returns `text` unchanged when it has no JSONC-only syntax.
 */
export function stripJsonc(text: string): string {
  return text
    .replace(COMMENT, (match) => (match.startsWith('"') ? match : " "))
    .replace(TRAILING_COMMA, (match) => (match === "," ? "" : match));
}

/** Like parseJsonObject, but also accepts the comments and trailing commas OpenCode allows in its configs. */
export function parseJsoncObject(text: string, label: string): JsonObject {
  try {
    return parseJsonObject(text, label);
  } catch (error) {
    const stripped = stripJsonc(text);
    if (stripped === text) throw error;
    try {
      return parseJsonObject(stripped, label);
    } catch (strippedError) {
      // Keep the syntax error's positions from the original text; a shape error stands as is.
      const syntax = strippedError instanceof Error && strippedError.cause instanceof SyntaxError;
      throw syntax ? error : strippedError;
    }
  }
}

/** A JSON config file's text: two-space indent and a final newline. */
export function toJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}
