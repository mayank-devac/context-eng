import { MAX_MEMORY_TOKENS, STATEMENT_CHECK_TOKENS } from "../../src/constants/limits.js";
import { STATEMENT_CHECK_ENV } from "../../src/constants/strings.js";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("the README states the memory size limits and off switch the code uses", () => {
  const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
  expect(readme).toContain(`| up to ${STATEMENT_CHECK_TOKENS} tokens |`);
  expect(readme).toContain(`| ${STATEMENT_CHECK_TOKENS + 1} to ${MAX_MEMORY_TOKENS} tokens |`);
  expect(readme).toContain(`| over ${MAX_MEMORY_TOKENS} tokens |`);
  expect(readme).toContain(`"${STATEMENT_CHECK_ENV}": "off"`);
});
