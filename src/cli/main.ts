#!/usr/bin/env node
import { assertNever } from "../lib/errors.js";
import { parseCommand, UsageError, USAGE, type Command } from "./commands.js";

// Each command loads only its own modules: the recall and prompt-enhance hooks run on every prompt and the legacy
// postsession hook only prints "{}", so neither should pay for the MCP SDK, zod or the installers.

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
    case "mcp":
      return runMcp(command);
    case "doctor":
      return runDoctorCommand(command);
    case "recall":
      return runRecall(command);
    case "hook":
      await runHook(command);
      // A timed-out keychain read can still hold a native worker; exit so the host is not kept waiting.
      return process.exit(0);
    case "prompt-enhance": {
      const { runPromptEnhanceHook } = await import("../hosts/prompt-enhance.js");
      await runPromptEnhanceHook(command.harness);
      return process.exit(0);
    }
    case "postsession": {
      const { runPostsessionHook } = await import("../hosts/postsession.js");
      return runPostsessionHook();
    }
    case "init":
      return (await import("./init.js")).runInit(command);
    case "init-hooks":
      return (await import("./init.js")).runInitHooks(command);
    case "init-pointers":
      return (await import("./init.js")).runInitPointers(command);
    default:
      return assertNever(command);
  }
}

async function runMcp(command: Extract<Command, { name: "mcp" }>): Promise<void> {
  const [{ Engine }, { runStdio }, { readStatementCheck }, { loadTypeSafeEvaluator, TypeSafeRelevanceEvaluator }] = await Promise.all([
    import("../memory/engine.js"),
    import("../mcp/server.js"),
    import("../retrieval/statement.js"),
    import("../retrieval/typesafe.js"),
  ]);
  const statementCheck = readStatementCheck(process.env);
  // Not awaited: the key loads while the server opens storage and answers the handshake.
  // The catch keeps a pending rejection from killing the server; search then stays local.
  const evaluator = loadTypeSafeEvaluator().catch((error: unknown) => {
    process.stderr.write(`[context-eng] TypeSafe key unavailable (${error instanceof Error ? error.name : "UnknownError"}); search stays local.\n`);
    return new TypeSafeRelevanceEvaluator({ apiKey: "" });
  });
  await runStdio(new Engine(command.project === undefined ? {} : { projectPath: command.project }), evaluator, { statementCheck });
}

async function runDoctorCommand(command: Extract<Command, { name: "doctor" }>): Promise<void> {
  const [os, { formatDoctor, runDoctor }, { resolveProjectPath }] = await Promise.all([
    import("node:os"),
    import("../hosts/doctor.js"),
    import("../memory/paths.js"),
  ]);
  const findings = runDoctor({ home: os.homedir(), projectPath: resolveProjectPath(command.project), env: process.env });
  console.log(formatDoctor(findings));
  process.exitCode = findings.some((item) => item.level !== "ok") ? 1 : 0;
}

async function runHook(command: Extract<Command, { name: "hook" }>): Promise<void> {
  const [{ runRecallHook }, { resolveProjectPath }] = await Promise.all([
    import("../hosts/recall-hook.js"),
    import("../memory/paths.js"),
  ]);
  await runRecallHook({
    harness: command.harness,
    mode: command.mode,
    local: command.local,
    ...(command.project === undefined ? {} : { projectPath: resolveProjectPath(command.project) }),
  });
}

async function runRecall(command: Extract<Command, { name: "recall" }>): Promise<void> {
  const [{ existingDirectory }, { Engine }, { renderMemoryContext, retrieveMemories }, { loadTypeSafeEvaluator }] = await Promise.all([
    import("../memory/paths.js"),
    import("../memory/engine.js"),
    import("../retrieval/retrieval.js"),
    import("../retrieval/typesafe.js"),
  ]);
  const projectPath = command.scope === "global" ? undefined : existingDirectory(command.project);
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
