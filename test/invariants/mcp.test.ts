import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { makeFolders, openInProcessServer } from "../mcp/harness.js";

const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
  name: string;
  version: string;
};

describe("invariant 11: the MCP server reports the package version", () => {
  it("the version in the MCP handshake equals package.json's version", async () => {
    const folders = makeFolders();
    const server = await openInProcessServer({ cwd: folders.plain, home: folders.home, contextHome: folders.contextHome });
    try {
      expect(server.client.getServerVersion()).toMatchObject({ name: manifest.name, version: manifest.version });
    } finally {
      await server.close();
      folders.cleanup();
    }
  });
});
