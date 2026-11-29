import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { errorMessage } from "../lib/errors.js";

/** The OS keychain entry that holds the TypeSafe key. */
export interface SecretStore {
  get(signal?: AbortSignal): Promise<string | null | undefined>;
  set(secret: string): Promise<void>;
}

export type TypeSafeKeyStatus = "present" | "saved" | "skipped";

export async function openOsKeychain(): Promise<SecretStore> {
  try {
    const { AsyncEntry } = await import("@napi-rs/keyring");
    const entry = new AsyncEntry("context-eng", "typesafe-api-key");
    return { get: (signal) => entry.getPassword(signal), set: (secret) => entry.setPassword(secret) };
  } catch (error) {
    const unavailable = () => Promise.reject(new Error(`OS keychain is unavailable. ${errorMessage(error)}`));
    return { get: unavailable, set: unavailable };
  }
}

/**
 * TYPESAFE_API_KEY wins; an empty value means local search without touching the keychain.
 * Otherwise the keychain is read; with `timeoutMs` a locked or prompting keychain is aborted
 * at the deadline, so callers like the recall hook never hang on it.
 */
export async function loadTypeSafeApiKey(
  { env = process.env, timeoutMs, store }: {
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number | undefined;
    store?: SecretStore;
  } = {},
): Promise<{ apiKey: string; warning?: string }> {
  if (env.TYPESAFE_API_KEY !== undefined) return { apiKey: env.TYPESAFE_API_KEY.trim() };
  const controller = new AbortController();
  const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
    controller.abort(new Error(`OS keychain did not answer within ${timeoutMs} ms.`));
  }, timeoutMs);
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(controller.signal.reason));
  });
  const read = async () => (store ?? await openOsKeychain()).get(controller.signal);
  try {
    return { apiKey: (await Promise.race([read(), aborted]))?.trim() ?? "" };
  } catch (error) {
    return { apiKey: "", warning: `TypeSafe keychain unreadable. Search will stay local. ${errorMessage(error)}` };
  } finally {
    clearTimeout(timer);
  }
}

/** What init says and returns, for a keychain with no key yet (`fresh`) or with one (`replace`). */
const KEY_SETUP = {
  fresh: {
    unchanged: "skipped",
    nonInteractive: "No TypeSafe key saved. Run context-eng init in a terminal to store one in the OS keychain.",
    intro: "The key is stored in the OS keychain for this login. It is not written to the project.",
    prompt: "TypeSafe API key (hidden, Enter to skip): ",
    empty: "Skipped. Search stays on local FTS5 until a key is saved.",
    failed: "Could not save the TypeSafe key. Search will stay local.",
    saved: "Saved the TypeSafe key in the OS keychain.",
  },
  replace: {
    unchanged: "present",
    nonInteractive: "TypeSafe key is already in the OS keychain.",
    intro: "A TypeSafe key is already saved. Enter a new key to replace it, or press Enter to keep it.",
    prompt: "New TypeSafe API key (hidden, Enter to keep the saved key): ",
    empty: "Kept the saved TypeSafe key.",
    failed: "Could not replace the TypeSafe key. The saved key is unchanged.",
    saved: "Replaced the TypeSafe key in the OS keychain.",
  },
} as const;

export async function ensureTypeSafeKey(options: {
  store: SecretStore;
  interactive: boolean;
  prompt?: (label: string) => Promise<string>;
  log?: (line: string) => void;
}): Promise<TypeSafeKeyStatus> {
  const { store, prompt = promptHidden, log = (line: string) => console.log(line) } = options;
  const done = (line: string, status: TypeSafeKeyStatus) => {
    log(line);
    return status;
  };
  let existing: string | null | undefined;
  try {
    existing = await store.get();
  } catch (error) {
    return done(`TypeSafe keychain unavailable. Search will stay local. ${errorMessage(error)}`, "skipped");
  }
  const text = existing?.trim() ? KEY_SETUP.replace : KEY_SETUP.fresh;
  if (!options.interactive) return done(text.nonInteractive, text.unchanged);
  log(text.intro);
  const key = (await prompt(text.prompt)).trim();
  if (key === "") return done(text.empty, text.unchanged);
  try {
    await store.set(key);
  } catch (error) {
    return done(`${text.failed} ${errorMessage(error)}`, text.unchanged);
  }
  return done(text.saved, "saved");
}

/** Reads one line from a terminal without echoing it; "" when stdin is not a terminal or closes. */
export async function promptHidden(
  label: string,
  input: NodeJS.ReadableStream & { isTTY?: boolean } = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): Promise<string> {
  if (!input.isTTY) return "";
  output.write(label);
  const muted = new Writable({ write: (_chunk, _encoding, next) => next() });
  const reader = createInterface({ input, output: muted, terminal: true, historySize: 0 });
  try {
    return await new Promise<string>((resolve, reject) => {
      reader.once("line", (line) => resolve(line.trim()));
      reader.once("close", () => resolve(""));
      reader.once("SIGINT", () => reject(new Error("TypeSafe key prompt aborted")));
    });
  } finally {
    reader.close();
    output.write("\n");
  }
}
