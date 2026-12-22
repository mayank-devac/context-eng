import js from "@eslint/js";
import tseslint from "typescript-eslint";

// Rule B8: `catch {}` with only a comment still swallows the error.
const NO_EMPTY_CATCH = {
  selector: "CatchClause > BlockStatement[body.length=0]",
  message: "Handle, rethrow or log the error; a catch block needs at least one statement.",
};
const LIMITS_IN_ONE_FILE = {
  selector: "VariableDeclarator[id.name=/^[A-Z][A-Z0-9_]+$/][init.type='Literal'][init.raw=/^[0-9]/]",
  message: "Put sizes, thresholds and timeouts in src/constants/limits.ts.",
};

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "no-restricted-syntax": ["error", NO_EMPTY_CATCH],
    },
  },
  {
    files: ["src/**/*.ts", "test/**/*.ts"],
    // Type-aware rules need the program; tsconfig.test.json covers src and test. Costs about 0.3 s.
    languageOptions: { parserOptions: { project: ["./tsconfig.test.json"], tsconfigRootDir: import.meta.dirname } },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
      "@typescript-eslint/consistent-type-imports": "error",
      // Rule B1: a switch over a union handles every member.
      "@typescript-eslint/switch-exhaustiveness-check": ["error", { considerDefaultExhaustiveForUnions: true }],
      // Rule B2: an async failure is awaited or handled, never dropped.
      "@typescript-eslint/no-floating-promises": "error",
    },
  },
  {
    files: ["src/**/*.ts"],
    // db.ts holds facts about the stored format; spawn-guard.ts runs before anything else loads.
    ignores: ["src/constants/**", "src/memory/db.ts", "src/cli/spawn-guard.ts"],
    rules: { "no-restricted-syntax": ["error", NO_EMPTY_CATCH, LIMITS_IN_ONE_FILE] },
  },
  {
    files: ["scripts/**/*.mjs"],
    languageOptions: { globals: { process: "readonly", console: "readonly" } },
  },
);
