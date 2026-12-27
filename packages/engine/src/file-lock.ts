import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { systemLocks, type FolderLock } from "./folder-lock.ts";
import { STATE_WORDS } from "./state-words.ts";

const WAIT_FOR_A_LIVING_HOLDER_MS = 5_000;
const NAMES_IGNORE_CASE: ReadonlySet<NodeJS.Platform> = new Set(["darwin", "win32"]);

export class NotSaved extends Error {
  constructor(readonly path: string, readonly reason: string) {
    super(STATE_WORDS.notSaved(basename(path), reason));
  }
}

export const withoutPlaces = (error: unknown): string => {
  const { code, message } = error as { code?: string; message?: string };
  return code ?? message ?? String(error);
};

const filesHeld = new Set<string>();
const foldersHeld = new Set<string>();
const NOTHING_THERE: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR"]);

function realOf(path: string): string {
  try { return realpathSync.native(path); } catch (error) {
    const parent = dirname(path);
    if (parent === path || !NOTHING_THERE.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
    return join(realOf(parent), basename(path));
  }
}

const asNamed = (path: string): string => (NAMES_IGNORE_CASE.has(process.platform) ? path.toLowerCase() : path);

function guardOf(path: string): { real: string; folder: string; file: string } {
  let real: string;
  try { real = realOf(dirname(resolve(path))); } catch (error) {
    throw new NotSaved(path, STATE_WORDS.folderNotLocked(withoutPlaces(error)));
  }
  const folder = asNamed(real);
  return { real, folder, file: join(folder, asNamed(basename(path))) };
}

export function withFileLock<T>(path: string, change: () => T, o: { waitMs?: number } = {}): T {
  const { real, folder, file } = guardOf(path);
  if (filesHeld.has(file)) throw new Error(`${path} is already being changed by this program, and a change made inside that one would be lost`);
  const lock = foldersHeld.has(folder) ? undefined : takeLock(path, real, folder, o.waitMs ?? WAIT_FOR_A_LIVING_HOLDER_MS);
  filesHeld.add(file);
  foldersHeld.add(folder);
  try { return change(); } finally {
    filesHeld.delete(file);
    if (lock) {
      foldersHeld.delete(folder);
      lock.release();
    }
  }
}

function takeLock(path: string, real: string, folder: string, waitMs: number): FolderLock {
  let lock: FolderLock | undefined;
  try {
    lock = systemLocks(real, folder, waitMs);
  } catch (error) {
    throw new NotSaved(path, STATE_WORDS.folderNotLocked(withoutPlaces(error)));
  }
  if (!lock) throw new NotSaved(path, STATE_WORDS.anotherIsSaving);
  return lock;
}
