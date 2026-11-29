import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          // Rule B8: `catch {}` with only a comment still swallows the error.
          selector: "CatchClause > BlockStatement[body.length=0]",
          message: "Handle, rethrow or log the error; a catch block needs at least one statement.",
        },
      ],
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
    files: ["scripts/**/*.mjs"],
    languageOptions: { globals: { process: "readonly", console: "readonly" } },
  },
);
