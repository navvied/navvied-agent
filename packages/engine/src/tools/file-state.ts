import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import type { ToolContext } from "../types.ts";

export const hashOf = (bytes: Uint8Array): string => createHash("sha1").update(bytes).digest("hex");

export async function hashFile(path: string): Promise<string> {
  const h = createHash("sha1");
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  return h.digest("hex");
}

export interface Writer { conversation: string; helper?: string }
interface Written extends Writer { hash: string; at: number }
const MOST_WRITTEN = 5_000;
const clock = (at: number): string => new Date(at).toTimeString().slice(0, 5);

export class FileWriters {
  readonly #last = new Map<string, Written>();

  constructor(private readonly nameOf: (conversation: string) => string | undefined = () => undefined) {}

  wrote(path: string, hash: string, by: Writer): void {
    this.#last.delete(path);
    this.#last.set(path, { ...by, hash, at: Date.now() });
    for (const old of this.#last.keys()) { if (this.#last.size <= MOST_WRITTEN) break; this.#last.delete(old); }
  }

  changedBy(path: string, hash: string, reader: Writer): string | undefined {
    const last = this.#last.get(path);
    if (!last || last.hash !== hash || (last.conversation === reader.conversation && last.helper === reader.helper)) return undefined;
    const own = last.conversation === reader.conversation, name = own ? (last.helper ? `the helper ${last.helper}` : "the agent that gave you this task") : this.nameOf(last.conversation);
    return `${name ?? "another conversation"} wrote it at ${clock(last.at)}`;
  }
}

export class FileState {
  readonly #seen = new Map<string, string>();

  constructor(private readonly writers: FileWriters = new FileWriters(), private readonly me: () => Writer = () => ({ conversation: "" })) {}

  wrote(path: string, hash: string): void { this.saw(path, hash); this.writers.wrote(path, hash, this.me()); }
  changedBy(path: string, bytes: Uint8Array): string | undefined { return this.writers.changedBy(path, hashOf(bytes), this.me()); }

  saw(path: string, hash: string): void { this.#seen.set(path, hash); }
  get(path: string): string | undefined { return this.#seen.get(path); }
}

export const readFirst = (path: string, why: string): string => `Error: ${why} Read it first: Read {"file_path": ${JSON.stringify(path)}}, then send this call again.`;

export function check(files: FileState | undefined, path: string, bytes: Uint8Array, unread = `${path} was not read in this conversation.`): "ok" | "stale" | string {
  if (!files) return "ok";
  const seen = files.get(path);
  if (!seen) return readFirst(path, unread);
  return seen === hashOf(bytes) ? "ok" : "stale";
}

export const changedSince = (files: FileState | undefined, path: string, bytes: Uint8Array): string => readFirst(path, `${path} changed after you read it (${files?.changedBy(path, bytes) ?? "something else wrote to it"}).`);

export function wrote(ctx: ToolContext, path: string, bytes: Uint8Array): void {
  ctx.files?.wrote(path, hashOf(bytes));
}
