const MAX_INPUT_BYTES = 1024 * 1024;

/** Reads one hook event from stdin as JSON, refusing more than 1 MiB. */
export async function readHookInput(): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    bytes += buffer.length;
    if (bytes > MAX_INPUT_BYTES) throw new Error("hook input exceeds 1 MiB");
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}
