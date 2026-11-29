import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { ensureTypeSafeKey, loadTypeSafeApiKey, promptHidden, type SecretStore } from "../../src/retrieval/secrets.js";

function memoryStore(initial: string | null = null): SecretStore & { saved: string | null } {
  const state = { saved: initial };
  return {
    get saved() {
      return state.saved;
    },
    get: async () => state.saved,
    set: async (secret: string) => {
      state.saved = secret;
    },
  };
}

const failingStore = (message: string): SecretStore => ({
  get: () => Promise.reject(new Error(message)),
  set: () => Promise.reject(new Error(message)),
});

describe("loadTypeSafeApiKey", () => {
  it("uses TYPESAFE_API_KEY, even empty, without touching the keychain", async () => {
    const store = failingStore("keychain must not be read");
    await expect(loadTypeSafeApiKey({ env: { TYPESAFE_API_KEY: " env-key " }, store })).resolves.toEqual({ apiKey: "env-key" });
    await expect(loadTypeSafeApiKey({ env: { TYPESAFE_API_KEY: "" }, store })).resolves.toEqual({ apiKey: "" });
  });

  it("reads the keychain when the env var is unset", async () => {
    await expect(loadTypeSafeApiKey({ env: {}, store: memoryStore(" stored-key ") })).resolves.toEqual({ apiKey: "stored-key" });
    await expect(loadTypeSafeApiKey({ env: {}, store: memoryStore() })).resolves.toEqual({ apiKey: "" });
    await expect(loadTypeSafeApiKey({ env: {}, timeoutMs: 50, store: memoryStore("saved") })).resolves.toEqual({ apiKey: "saved" });
  });

  it("stays local with a warning when the keychain read fails", async () => {
    for (const timeoutMs of [undefined, 50]) {
      await expect(loadTypeSafeApiKey({ env: {}, timeoutMs, store: failingStore("locked") })).resolves.toEqual({
        apiKey: "",
        warning: "TypeSafe keychain unreadable. Search will stay local. locked",
      });
    }
  });
});

describe("ensureTypeSafeKey", () => {
  const quiet = () => undefined;
  const noPrompt = () => Promise.reject(new Error("should not prompt"));

  it.each([
    { saved: "already", status: "present" },
    { saved: null, status: "skipped" },
  ])("does not prompt when stdin is not a terminal (saved: $saved)", async ({ saved, status }) => {
    const store = memoryStore(saved);
    await expect(ensureTypeSafeKey({ store, interactive: false, prompt: noPrompt, log: quiet })).resolves.toBe(status);
    expect(store.saved).toBe(saved);
  });

  it.each([
    { saved: "already", entered: "  next-key  ", status: "saved", after: "next-key", line: "Replaced the TypeSafe key" },
    { saved: "already", entered: "  ", status: "present", after: "already", line: "Kept the saved TypeSafe key." },
    { saved: null, entered: "  secret-key  ", status: "saved", after: "secret-key", line: "Saved the TypeSafe key" },
    { saved: null, entered: "   ", status: "skipped", after: null, line: "Skipped. Search stays on local FTS5" },
  ])("answers '$entered' over saved $saved with $status", async ({ saved, entered, status, after, line }) => {
    const store = memoryStore(saved);
    const lines: string[] = [];
    const result = await ensureTypeSafeKey({
      store, interactive: true, prompt: () => Promise.resolve(entered), log: (text) => lines.push(text),
    });
    expect(result).toBe(status);
    expect(store.saved).toBe(after);
    expect(lines.join("\n")).toContain(line);
  });

  it.each([
    { saved: null, status: "skipped", line: "Could not save the TypeSafe key. Search will stay local. denied" },
    { saved: "already", status: "present", line: "The saved key is unchanged. denied" },
  ])("continues when the keychain cannot be written (saved: $saved)", async ({ saved, status, line }) => {
    const store: SecretStore = { get: async () => saved, set: () => Promise.reject(new Error("denied")) };
    const lines: string[] = [];
    const result = await ensureTypeSafeKey({
      store, interactive: true, prompt: () => Promise.resolve("next-key"), log: (text) => lines.push(text),
    });
    expect(result).toBe(status);
    expect(lines.join("\n")).toContain(line);
  });

  it("stays local when the keychain cannot be read", async () => {
    const lines: string[] = [];
    const result = await ensureTypeSafeKey({
      store: failingStore("no keychain"), interactive: true, prompt: noPrompt, log: (text) => lines.push(text),
    });
    expect(result).toBe("skipped");
    expect(lines).toEqual(["TypeSafe keychain unavailable. Search will stay local. no keychain"]);
  });
});

describe("promptHidden", () => {
  function terminal() {
    const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => input });
    const output = new PassThrough();
    let shown = "";
    output.on("data", (chunk: Buffer) => (shown += chunk.toString()));
    return { input, output, shown: () => shown };
  }

  it("reads one edited line without echoing it", async () => {
    const tty = terminal();
    const answer = promptHidden("Key: ", tty.input, tty.output);
    tty.input.write(" se\u007fecret \r");
    await expect(answer).resolves.toBe("secret");
    expect(tty.shown()).toBe("Key: \n");
  });

  it("treats Ctrl+D as an empty answer and Ctrl+C as an abort", async () => {
    const closed = terminal();
    const empty = promptHidden("Key: ", closed.input, closed.output);
    closed.input.write("\u0004");
    await expect(empty).resolves.toBe("");
    const interrupted = terminal();
    const aborted = promptHidden("Key: ", interrupted.input, interrupted.output);
    interrupted.input.write("abc\u0003");
    await expect(aborted).rejects.toThrow("TypeSafe key prompt aborted");
  });

  it("answers empty without prompting when stdin is not a terminal", async () => {
    const output = new PassThrough();
    await expect(promptHidden("Key: ", new PassThrough(), output)).resolves.toBe("");
    expect(output.read()).toBeNull();
  });
});
