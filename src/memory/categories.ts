import { editDistance } from "./text.js";

export const CATEGORIES = [
  "instruction",
  "mistake",
  "preference",
  "decision",
  "constraint",
  "workflow",
] as const;

/** Categories are extensible; these six names retain their built-in behavior. */
export type Category = string;

/** Built-in categories that leave staging immediately on create. */
export const AUTO_PROMOTE: ReadonlySet<string> = new Set([
  "instruction",
  "decision",
  "constraint",
  "mistake",
]);

export type Scope = "global" | "project";
/** A scope filter that may also mean "both scopes". */
export const SCOPE_CHOICES = ["global", "project", "both"] as const;
export type ScopeChoice = (typeof SCOPE_CHOICES)[number];
/** Whose memories a store holds: the user's global notes or one project's. */
export type ScopeOwner = { scope: "global" } | { scope: "project"; projectKey: string; projectPath: string };

export const STAGING = "staging";
export const MAX_TOKENS = 800;
/** Above this, Jev must agree that a new text is one statement (when Jev can be asked). */
export const STATEMENT_CHECK_TOKENS = 250;
export const MAX_HITS = 50;
export const MAX_READ_TOKENS = 4000;
export const MAX_SEARCH_CATEGORIES = 4;
export const MAX_JEV_CANDIDATES = 30;
/** Max parallel Jev requests. Candidates after 90 are skipped. */
export const MAX_JEV_BATCHES = 3;
/** Invariant 7: Jev sees at most this many candidates per search, in batches of MAX_JEV_CANDIDATES. */
export const MAX_JEV_EVALUATE_COUNT = MAX_JEV_CANDIDATES * MAX_JEV_BATCHES;
export const MAX_EXHAUSTIVE_SEARCH_ROWS = 60;
export const MAX_EXHAUSTIVE_SEARCH_TOKENS = 12_000;
export const MAX_CATEGORY_LENGTH = 64;
export const MAX_FILTER_VALUES = 10;
export const MAX_FILTER_VALUE_LENGTH = 64;
export const NEAR_CATEGORY_SIMILARITY = 0.8;

export function isCategory(value: unknown): value is Category {
  if (typeof value !== "string") return false;
  const normalized = displayCategory(value);
  const hasControlCharacter = [...normalized].some((character) => {
    const code = character.charCodeAt(0);
    return code <= 31 || code === 127;
  });
  return normalized.length > 0 && normalized.length <= MAX_CATEGORY_LENGTH && !hasControlCharacter;
}

export function canonicalCategory(value: string): string {
  return displayCategory(value).toLocaleLowerCase("en-US");
}

export function displayCategory(value: string): string {
  return value.normalize("NFKC").trim();
}

/** The most similar other built-in or existing category name, when one is close enough to be a likely typo. */
export function nearestCategory(requested: string, existing: readonly string[]): string | undefined {
  const canonical = canonicalCategory(requested);
  return [...new Set([...CATEGORIES, ...existing])]
    .map((candidate) => ({ candidate, similarity: categoryNameSimilarity(requested, candidate) }))
    .filter(({ candidate, similarity }) =>
      similarity >= NEAR_CATEGORY_SIMILARITY && canonicalCategory(candidate) !== canonical)
    .sort((left, right) => right.similarity - left.similarity || left.candidate.localeCompare(right.candidate))[0]
    ?.candidate;
}

/** Returns how much of two category names matches, from 0 to 1. */
function categoryNameSimilarity(left: string, right: string): number {
  const a = comparableCategory(left);
  const b = comparableCategory(right);
  if (a === b) return 1;
  if (a.length === 0 || b.length === 0) return 0;
  const longest = Math.max(a.length, b.length);
  return 1 - editDistance(a, b, longest) / longest;
}

function comparableCategory(value: string): string {
  return canonicalCategory(value).replace(/[^\p{L}\p{N}]+/gu, "");
}
