import fc from "fast-check";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";
import { openCatalog, openCategoryDb } from "../../src/memory/db.js";

// Another app's server, creating the same database: it takes the write lock, reports, then lets go.
const OTHER_SERVER = `
  const { parentPort, workerData } = require("node:worker_threads");
  const db = new (require("better-sqlite3"))(workerData.file);
  if (workerData.wal) db.pragma("journal_mode = WAL");
  db.exec("BEGIN " + workerData.lock);
  parentPort.postMessage("locked");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, workerData.holdMs);
  db.exec("COMMIT");
  db.close();
`;

const OPENERS = { catalog: openCatalog, category: openCategoryDb };

describe("two servers starting at once", () => {
  it("opens a database another server is creating, for any lock and any short hold", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("catalog" as const, "category" as const),
        fc.constantFrom("IMMEDIATE", "EXCLUSIVE"),
        fc.boolean(),
        fc.integer({ min: 0, max: 80 }),
        async (kind, lock, wal, holdMs) => {
          const dir = mkdtempSync(path.join(os.tmpdir(), "ce-start-"));
          const file = path.join(dir, "memory.db");
          const other = new Worker(OTHER_SERVER, { eval: true, workerData: { file, lock, wal, holdMs } });
          const exited = new Promise((resolve) => other.once("exit", resolve));
          try {
            await new Promise((resolve, reject) => { other.once("message", resolve); other.once("error", reject); });
            const db = OPENERS[kind](file);
            try {
              expect(db.pragma("journal_mode", { simple: true })).toBe("wal");
            } finally {
              db.close();
            }
          } finally {
            await exited;
            rmSync(dir, { recursive: true, force: true });
          }
        },
      ),
      { numRuns: 25 },
    );
  });
});
