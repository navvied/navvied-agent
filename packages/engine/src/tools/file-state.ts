import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import type { ToolContext } from "../types.ts";

export const hashOf = (bytes: Uint8Array): string => createHash("sha1").update(bytes).digest("hex");

/** The hash of a file of any size, read in pieces. */
export async function hashFile(path: string): Promise<string> {
  const h = createHash("sha1");
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  return h.digest("hex");
}

/**
 * The files a conversation has read or written, by path: the write tools refuse to change a file the model has never read, and a file
 * that changed since it was read, because their edit would rest on text the model no longer has.
 */
export class FileState {
  readonly #seen = new Map<string, string>();

  saw(path: string, hash: string): void { this.#seen.set(path, hash); }
  get(path: string): string | undefined { return this.#seen.get(path); }
}

/** The corrective message for a write tool that needs the file read first. It carries the call to make. */
export const readFirst = (path: string, why: string): string => `Error: ${why} Read it first: Read {"file_path": ${JSON.stringify(path)}}, then send this call again.`;

/**
 * Whether a change to an existing file rests on what the model has seen: `ok`, `stale` (read before, changed since: only an exact,
 * unambiguous edit may go on), or a message to give the model.
 */
export function check(files: FileState | undefined, path: string, bytes: Uint8Array, unread = `${path} was not read in this conversation.`): "ok" | "stale" | string {
  if (!files) return "ok";
  const seen = files.get(path);
  if (!seen) return readFirst(path, unread);
  return seen === hashOf(bytes) ? "ok" : "stale";
}

export const changedSince = (path: string): string => readFirst(path, `${path} changed after you read it (something else wrote to it).`);

/** Records what a conversation now knows of a file it has just written, so that its next change needs no new read. */
export function wrote(ctx: ToolContext, path: string, bytes: Uint8Array): void {
  ctx.files?.saw(path, hashOf(bytes));
}
