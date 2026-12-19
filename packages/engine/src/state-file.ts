import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { NotSaved, withFileLock } from "./file-lock.ts";
import type { Check } from "./state-shape.ts";
import { STATE_WORDS } from "./state-words.ts";
import { flushFolder, replaceFile } from "./replace-file.ts";

export const OWNER_ONLY = 0o600;
const OWNER_ONLY_FOLDER = 0o700;
const LEFT_TO_THE_PERSONS_UMASK = 0o666;
const MOST_LINKS = 40;
const SYSTEM_ERROR = /^E[A-Z0-9]+$/;
const NOTHING_THERE: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR"]);

class NotRead extends NotSaved {
  constructor(path: string, sentence: string) {
    super(path, sentence);
    this.message = sentence;
  }
}

export function readState<T>(path: string, whole: Check): T | undefined {
  let text: string;
  try { text = readFileSync(path, "utf8"); } catch (error) {
    if (NOTHING_THERE.has((error as NodeJS.ErrnoException).code ?? "")) return undefined;
    throw new NotRead(path, STATE_WORDS.unreadable(basename(path)));
  }
  const saved = parsedJson(text);
  if (whole(saved)) return saved as T;
  throw new NotRead(path, STATE_WORDS.damaged(basename(path)));
}

export function removeState(path: string): void {
  try { rmSync(path, { force: true }); } catch (error) {
    const refused = new NotSaved(path, "");
    refused.message = STATE_WORDS.notDeleted(basename(path), (error as NodeJS.ErrnoException).code ?? "unknown");
    throw refused;
  }
}

const parsedJson = (text: string): unknown => {
  try { return JSON.parse(text); } catch { return undefined; }
};

export function linkedTarget(path: string): string {
  let at = path;
  for (let hop = 0; hop < MOST_LINKS; hop++) {
    try {
      if (!lstatSync(at).isSymbolicLink()) return at;
      at = resolve(dirname(at), readlinkSync(at));
    } catch { return at; }
  }
  throw new Error(`${path} is a chain of links that does not end`);
}

export const modeOf = (target: string): number | undefined => { try { return statSync(target).mode & 0o777; } catch { return undefined; } };

export function writeAtomically(path: string, data: string | Uint8Array, o: { mode?: number | "kept"; durable?: boolean } = {}): void {
  const durable = o.durable ?? true;
  let target: string;
  try { target = replacedWhole(path, data, o.mode, durable); } catch (error) { throw asNotSaved(path, error); }
  if (durable) flushWhatIsSaved(target);
}

const makeFolderOf = (target: string, mode: number | "kept" | undefined): void => {
  mkdirSync(dirname(target), { recursive: true, ...(mode === undefined ? { mode: OWNER_ONLY_FOLDER } : {}) });
};

function replacedWhole(path: string, data: string | Uint8Array, mode: number | "kept" | undefined, durable: boolean): string {
  const target = linkedTarget(path);
  makeFolderOf(target, mode);
  const forced = mode === "kept" ? modeOf(target) : mode;
  const created = forced ?? (mode === "kept" ? LEFT_TO_THE_PERSONS_UMASK : OWNER_ONLY);
  const temp = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    const file = openSync(temp, "wx", created);
    try { writeFileSync(file, data); if (durable) fsyncSync(file); } finally { closeSync(file); }
    if (forced !== undefined) chmodSync(temp, forced);
    replaceFile(temp, target);
  } catch (e) {
    rmSync(temp, { force: true });
    throw e;
  }
  return target;
}

function asNotSaved(path: string, error: unknown): unknown {
  const code = (error as NodeJS.ErrnoException).code;
  return code && SYSTEM_ERROR.test(code) ? new NotSaved(path, STATE_WORDS.refusedBySystem(code)) : error;
}

function flushWhatIsSaved(target: string): void {
  try { flushFolder(dirname(target)); } catch (error) {
    process.emitWarning(STATE_WORDS.folderNotFlushed(target, error instanceof Error ? error.message : String(error)));
  }
}

export function lockedChange<T>(path: string, change: () => T, o: { mode?: "kept" } = {}): T {
  const target = linkedTarget(path);
  try { makeFolderOf(target, o.mode); } catch (error) { throw asNotSaved(path, error); }
  return withFileLock(target, change);
}

export function changeIfPossible(path: string, change: () => void): void {
  try { lockedChange(path, change); } catch (error) {
    if (!(error instanceof NotSaved)) throw error;
    process.emitWarning(`${error.message} (${error.path})`);
  }
}
