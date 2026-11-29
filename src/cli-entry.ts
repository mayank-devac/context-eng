#!/usr/bin/env node
import { checkSpawnDepth, DEPTH_VARIABLE } from "./cli/spawn-guard.js";
import { errorMessage } from "./lib/errors.js";

// Check the copy limit before loading the CLI, so a runaway copy exits in a
// few milliseconds without opening databases or native modules.
const spawn = checkSpawnDepth(process.env);
if (!spawn.ok) {
  console.error(spawn.message);
  process.exit(1);
}
process.env[DEPTH_VARIABLE] = spawn.nextDepth;

const { main } = await import("./cli/main.js");

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exit(1);
});
