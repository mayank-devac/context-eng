import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseJsonObject, parseJsoncObject, stripJsonc } from "../../src/lib/json-config.js";

describe("stripJsonc", () => {
  it("drops comments and trailing commas but leaves strings alone", () => {
    const text = '{\n  // line\n  "url": "http://x//y", /* block */ "s": "a, }\\" // b",\n  "list": [1, 2,],\n}\n';
    expect(JSON.parse(stripJsonc(text))).toEqual({ url: "http://x//y", s: 'a, }" // b', list: [1, 2] });
  });

  it("returns any plain JSON unchanged", () => {
    fc.assert(fc.property(fc.jsonValue(), fc.boolean(), (value, pretty) => {
      const text = JSON.stringify(value, null, pretty ? 2 : undefined);
      return stripJsonc(text) === text;
    }));
  });

  it("reads back the same value after comments and trailing commas are added", () => {
    const comment = fc.constantFrom("// note\n", "/* note */", "/* a, } ] // */");
    fc.assert(fc.property(fc.array(fc.jsonValue({ maxDepth: 1 }), { maxLength: 4 }), comment, (items, note) => {
      const text = `[${note}${items.map((item) => `${JSON.stringify(item)},${note}`).join("")}]`;
      return JSON.stringify(JSON.parse(stripJsonc(text))) === JSON.stringify(items);
    }));
  });
});

describe("parseJsoncObject", () => {
  it("reads JSONC and keeps the strict error for text that is not JSONC either", () => {
    expect(parseJsoncObject('{ "a": 1, // c\n }', "Config")).toEqual({ a: 1 });
    expect(() => parseJsoncObject("{ // c\n", "Config")).toThrow("Config is invalid JSON");
    expect(() => parseJsoncObject("[1] // c", "Config")).toThrow("Config must be a JSON object");
  });

  it("parseJsonObject stays strict", () => {
    expect(() => parseJsonObject('{ "a": 1, }', "Config")).toThrow("Config is invalid JSON");
  });
});
