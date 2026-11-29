#!/usr/bin/env node
import os from "node:os";
import { assertNever } from "../lib/errors.js";
import { formatDoctor, runDoctor } from "../hosts/doctor.js";
import { runPostsessionHook } from "../hosts/postsession.js";
import { runRecallHook } from "../hosts/recall-hook.js";
import { Engine } from "../memory/engine.js";
import { resolveProjectPath } from "../memory/paths.js";
import { runStdio } from "../mcp/server.js";
import { renderMemoryContext, retrieveMemories } from "../retrieval/retrieval.js";
import { loadTypeSafeEvaluator } from "../retrieval/typesafe.js";
import { parseCommand, UsageError, USAGE, type Command } from "./commands.js";
import { existingDirectory, runInit, runInitHooks, runInitPointers } from "./init.js";

export { promptHookSetup } from "./init.js";

function usage(exitCode: 0 | 1): never {
  (exitCode === 0 ? console.log : console.error)(USAGE);
  process.exit(exitCode);
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  let command: Command;
  try {
    command = parseCommand(argv);
  } catch (error) {
    if (error instanceof UsageError) usage(1);
    throw error;
  }
  switch (command.name) {
    case "help":
      return usage(0);
    case "mcp": {
      const evaluator = await loadTypeSafeEvaluator();
      await runStdio(new Engine(command.project === undefined ? {} : { projectPath: command.project }), evaluator);
      return;
    }
    case "doctor": {
      const findings = runDoctor({ home: os.homedir(), projectPath: resolveProjectPath(command.project), env: process.env });
      console.log(formatDoctor(findings));
      process.exitCode = findings.some((item) => item.level !== "ok") ? 1 : 0;
      return;
    }
    case "recall":
      return runRecall(command);
    case "hook":
      await runRecallHook({
        harness: command.harness,
        mode: command.mode,
        local: command.local,
        ...(command.project === undefined ? {} : { projectPath: resolveProjectPath(command.project) }),
      });
      // A timed-out keychain read can still hold a native worker; exit so the host is not kept waiting.
      return process.exit(0);
    case "postsession":
      return runPostsessionHook();
    case "init":
      return runInit(command);
    case "init-hooks":
      return runInitHooks(command);
    case "init-pointers":
      return runInitPointers(command);
    default:
      return assertNever(command);
  }
}

async function runRecall(command: Extract<Command, { name: "recall" }>): Promise<void> {
  const projectPath = command.scope === "global"
    ? undefined
    : existingDirectory(command.project, (resolved) => `project path must be an existing directory: ${resolved}`);
  const engine = new Engine(projectPath === undefined ? {} : { projectPath });
  try {
    const evaluator = command.local ? undefined : await loadTypeSafeEvaluator();
    const { query, scope, limit } = command;
    const outcome = await retrieveMemories(engine, { query, filters: { scope }, limit }, evaluator);
    process.stdout.write(`${renderMemoryContext(outcome, engine.projectPath)}\n`);
  } finally {
    engine.close();
  }
}
