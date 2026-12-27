import { watch, type FSWatcher } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { debuglog } from "node:util";
import { onStateWritten } from "./state-file.ts";

const FILES_OF_A_PLACE = 5;
const OPEN_FILES_MACOS_DEFAULT = 256;
const OPEN_FILES_FOR_WATCHING = OPEN_FILES_MACOS_DEFAULT / 2;
const PLACES_WATCHED = Math.floor(OPEN_FILES_FOR_WATCHING / FILES_OF_A_PLACE);
export const MOST_NOTES_WATCHED = FILES_OF_A_PLACE * PLACES_WATCHED;
const NOT_THERE: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR"]);
const WATCH_WORDS = {
  letGo: (file: string): string => `more notes files are open than are watched, first ${file}; each is checked again when it is next read or written`,
  notOpened: (dir: string, why: string): string => `navvied: notes in ${dir} are not watched for outside changes (${why}); they are checked again when next read or written`,
  stopped: (dir: string, why: string): string => `navvied: watching notes in ${dir} stopped (${why}); they are checked again when next read or written`,
  notTold: (why: string): string => `navvied: a change of notes was not handed on: ${why}`,
};

const whyOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const logged = (line: string): void => { process.emitWarning(line); };
const debug = debuglog("navvied");
const toldOnce = new Set<string>();
export const saidOnce = (kind: string, line: string): void => { if (toldOnce.has(kind)) return; toldOnce.add(kind); debug(line); };

interface Watched { watcher: FSWatcher; names: Set<string> }
const closedAfterThisTurn = (watcher: FSWatcher): void => { setImmediate(() => watcher.close()); };

export class NotesWatch {
  readonly #dirs = new Map<string, Watched>();
  readonly #files = new Set<string>();
  readonly #pinned = new Map<string, number>();
  constructor(private readonly most: number, private readonly changed: (file: string) => void, private readonly said: (line: string) => void = logged) {}

  hold(files: readonly string[]): void { for (const file of files) this.#hold(file); }
  pin(files: readonly string[]): () => void {
    for (const file of files) { this.#pinned.set(file, (this.#pinned.get(file) ?? 0) + 1); this.#hold(file); }
    return () => { for (const file of files) { const left = (this.#pinned.get(file) ?? 1) - 1; if (left) this.#pinned.set(file, left); else this.#pinned.delete(file); } };
  }
  watched(): string[] { return [...this.#files]; }
  close(): void { for (const at of this.#dirs.values()) at.watcher.close(); this.#dirs.clear(); this.#files.clear(); }

  #hold(file: string): void {
    if (this.#files.delete(file)) { this.#files.add(file); return; }
    const dir = dirname(file), at = this.#dirs.get(dir) ?? this.#open(dir);
    if (!at) return;
    at.names.add(basename(file));
    this.#files.add(file);
    if (this.#files.size <= this.most) return;
    const oldest = [...this.#files].find((f) => !this.#pinned.has(f));
    if (oldest === undefined) return;
    this.#let(oldest);
    saidOnce("watch", WATCH_WORDS.letGo(oldest));
  }

  #let(file: string): void {
    this.#files.delete(file);
    const dir = dirname(file), at = this.#dirs.get(dir);
    if (!at) return;
    at.names.delete(basename(file));
    if (!at.names.size) { closedAfterThisTurn(at.watcher); this.#dirs.delete(dir); }
  }

  #open(dir: string): Watched | undefined {
    try {
      const names = new Set<string>();
      const watcher = watch(dir, (_kind, seen) => { if (seen && names.has(String(seen))) this.changed(join(dir, String(seen))); }).unref();
      watcher.on("error", (error) => { this.said(WATCH_WORDS.stopped(dir, whyOf(error))); for (const name of [...names]) this.#let(join(dir, name)); });
      const at = { watcher, names };
      this.#dirs.set(dir, at);
      return at;
    } catch (error) {
      if (!NOT_THERE.has((error as NodeJS.ErrnoException).code ?? "")) this.said(WATCH_WORDS.notOpened(dir, whyOf(error)));
      return undefined;
    }
  }
}

const touchHeard = new Set<(files: ReadonlySet<string>) => void>();
let pending: Set<string> | undefined;

export const onNotesTouched = (hear: (files: ReadonlySet<string>) => void): (() => void) => { touchHeard.add(hear); return () => { touchHeard.delete(hear); }; };
export const touches = (files: ReadonlySet<string>, file: string): boolean => { for (const t of files) if (file === t || file.startsWith(t + sep)) return true; return false; };

function tellTouched(): void {
  const files = pending!;
  pending = undefined;
  watcher.hold([...files].filter((f) => pinnedKnown.has(f)));
  for (const hear of touchHeard) { try { hear(files); } catch (error) { logged(WATCH_WORDS.notTold(whyOf(error))); } }
}

export function notesTouched(path: string): void {
  if (!pending) { pending = new Set(); queueMicrotask(tellTouched); }
  pending.add(path);
}

const MOST_NOTES_KNOWN = 16 * MOST_NOTES_WATCHED;
const known = new Set<string>();
const knownDirs = new Map<string, number>();

function know(file: string): void {
  if (known.delete(file)) { known.add(file); return; }
  known.add(file);
  knownDirs.set(dirname(file), (knownDirs.get(dirname(file)) ?? 0) + 1);
  if (known.size <= MOST_NOTES_KNOWN) return;
  const oldest = [...known].find((f) => !pinnedKnown.has(f));
  if (oldest === undefined) return;
  const dir = dirname(oldest), left = (knownDirs.get(dir) ?? 1) - 1;
  known.delete(oldest);
  if (left) knownDirs.set(dir, left);
  else knownDirs.delete(dir);
}

const watcher = new NotesWatch(MOST_NOTES_WATCHED, notesTouched);
const pinnedKnown = new Map<string, number>();
export const watchNotes = (files: readonly string[]): void => { for (const file of files) know(file); watcher.hold(files); };
export function holdNotes(files: readonly string[]): () => void {
  for (const file of files) { pinnedKnown.set(file, (pinnedKnown.get(file) ?? 0) + 1); know(file); }
  const unpin = watcher.pin(files);
  return () => { unpin(); for (const file of files) { const left = (pinnedKnown.get(file) ?? 1) - 1; if (left) pinnedKnown.set(file, left); else pinnedKnown.delete(file); } };
}
const wanted = new Set<(path: string) => boolean>();
export const onNotesWanted = (wants: (path: string) => boolean): (() => void) => { wanted.add(wants); return () => { wanted.delete(wants); }; };
const isWanted = (path: string): boolean => { if (known.has(path) || knownDirs.has(path)) return true; for (const wants of wanted) if (wants(path)) return true; return false; };
onStateWritten((path) => { if (isWanted(path)) notesTouched(path); });
