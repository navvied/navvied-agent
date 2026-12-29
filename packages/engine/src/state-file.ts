import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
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
const PROJECT_FOLDER = ".navvied";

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

export const setAsideDamaged = (path: string): void => { renameSync(path, `${path}.damaged-${Date.now()}`); stateChanged(path); };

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

function realOfWhatExists(path: string): string {
  let at = path;
  while (!existsSync(at) && dirname(at) !== at) at = dirname(at);
  return join(realpathSync(at), relative(at, path));
}

const isLinkSync = (path: string): boolean => { try { return lstatSync(path).isSymbolicLink(); } catch { return false; } };

function refuseLeavingTheProject(path: string, target: string): void {
  const parts = resolve(path).split(sep), at = parts.lastIndexOf(PROJECT_FOLDER);
  if (at <= 0) return;
  if (isLinkSync(path)) throw new NotSaved(path, STATE_WORDS.leavesTheProject);
  const project = realOfWhatExists(parts.slice(0, at).join(sep) || sep), real = realOfWhatExists(target), inside = relative(project, real);
  if (!inside || inside.startsWith("..") || resolve(project, inside) !== real) throw new NotSaved(path, STATE_WORDS.leavesTheProject);
}

const writtenHeard = new Set<(path: string) => void>();
export const onStateWritten = (hear: (path: string) => void): (() => void) => { writtenHeard.add(hear); return () => { writtenHeard.delete(hear); }; };
export function stateChanged(path: string): void { for (const hear of writtenHeard) hear(path); }

const flushing = new Map<string, { again: boolean; done: Promise<void> }>();

export function flushSoon(path: string): void {
  const under = flushing.get(path);
  if (under) { under.again = true; return; }
  const flush = { again: false, done: Promise.resolve() };
  flushing.set(path, flush);
  flush.done = flushFile(path).catch((error: unknown) => {
    if (!NOTHING_THERE.has((error as NodeJS.ErrnoException).code ?? "")) process.emitWarning(STATE_WORDS.notFlushed(path, error instanceof Error ? error.message : String(error)));
  }).finally(() => { flushing.delete(path); if (flush.again) flushSoon(path); });
}

export async function flushed(): Promise<void> {
  while (flushing.size) await Promise.all([...flushing.values()].map((flush) => flush.done));
}

async function flushFile(path: string): Promise<void> {
  const file = await open(path, "r+");
  try { await file.sync(); } finally { await file.close(); }
}

export function appendLine(path: string, line: string): void {
  const file = openSync(path, "a", OWNER_ONLY);
  try { writeFileSync(file, line); } finally { closeSync(file); }
  flushSoon(path);
  stateChanged(path);
}

export interface StateWrite { path: string; data: string | Uint8Array; mode?: number | "kept" }

export function writeAtomically(path: string, data: string | Uint8Array, o: { mode?: number | "kept"; durable?: boolean } = {}): void {
  writeAll([{ path, data, mode: o.mode }], o.durable ?? true ? flushWhatIsSaved : undefined);
}

export const writeAllAtomically = (writes: readonly StateWrite[], flush: (target: string) => void = flushWhatIsSaved): void => writeAll(writes, flush);

function writeAll(writes: readonly StateWrite[], flush: ((target: string) => void) | undefined): void {
  const written: { path: string; target: string }[] = [];
  try {
    for (const w of writes) {
      refuseLeavingTheProject(w.path, linkedTarget(w.path));
      try { written.push({ path: w.path, target: replacedWhole(w.path, w.data, w.mode, flush !== undefined) }); } catch (error) { throw asNotSaved(w.path, error); }
    }
  } finally {
    if (flush) for (const target of new Map(written.map((w) => [dirname(w.target), w.target])).values()) flush(target);
    for (const w of written) stateChanged(w.path);
  }
}

const ALL_RIGHTS = 0o7777;
let wholeTemps = 0;

export function replaceWhole(path: string, data: Uint8Array): void {
  const target = existsSync(path) ? realpathSync(path) : path;
  const temp = join(dirname(target), `.${basename(target)}.${process.pid}.${++wholeTemps}.tmp`);
  try {
    writeFileSync(temp, data);
    if (existsSync(target)) chmodSync(temp, statSync(target).mode & ALL_RIGHTS);
    renameSync(temp, target);
  } catch (e) { rmSync(temp, { force: true }); throw e; }
  stateChanged(path);
}

export function removeWhole(path: string, o: { force?: boolean } = {}): void {
  rmSync(path, o);
  stateChanged(path);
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
  refuseLeavingTheProject(path, target);
  try { makeFolderOf(target, o.mode); } catch (error) { throw asNotSaved(path, error); }
  return withFileLock(target, change);
}

export function changeIfPossible(path: string, change: () => void): void {
  try { lockedChange(path, change); } catch (error) {
    if (!(error instanceof NotSaved)) throw error;
    process.emitWarning(`${error.message} (${error.path})`);
  }
}
