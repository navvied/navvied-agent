import { isUtf8 } from "node:buffer";
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, opendirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { RestoreEntry } from "@navvied/protocol";
import { MERGE_BYTES_MAX } from "./line-merge.ts";
import { replaceFile } from "./replace-file.ts";
import { readState, writeAtomically } from "./state-file.ts";
import { isText, mapOf, oneOf, shaped } from "./state-shape.ts";

export interface FileChange { path: string; change: RestoreEntry["change"] }
export interface Compared { changes: FileChange[]; large: string[] }
interface Kept { whole: boolean; files: Record<string, string> }
interface Found { size: number; key: string }

const CLOCK_STEP_MS = 2_000;

const FILES_MAX = 2_000;
const FOLDERS_MAX = 2_000;
const BYTES_MAX = 32_000_000;
export const FILE_MAX = 8_000_000;
const NEW_FILES_MAX = 20_000;
const NOT_WALKED: ReadonlySet<string> = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", ".cache"]);
const NOT_THERE = "";
const NOT_COPIED = "-";
const isKept = shaped({ whole: oneOf(true, false), files: mapOf(isText) });

export const holds = (folder: string, path: string): boolean => { const rel = relative(folder, path); return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)); };
const walked = (rel: string): boolean => !rel.split(sep).some((part) => NOT_WALKED.has(part));

function found(path: string): Found | undefined {
  try {
    const s = lstatSync(path, { bigint: true });
    if (!s.isFile()) return undefined;
    const size = Number(s.size), changed = Math.max(Number(s.mtimeMs), Number(s.ctimeMs)), mayChangeUnseen = Date.now() - changed < CLOCK_STEP_MS && size <= BYTES_MAX;
    return { size, key: Bun.hash(`${path}\0${s.size}\0${s.mtimeNs}\0${s.ctimeNs}\0${s.ino}\0${mayChangeUnseen ? Bun.hash(readFileSync(path)) : ""}`).toString(36) };
  } catch { return undefined; }
}

export function isFolder(path: string): boolean { try { return lstatSync(path).isDirectory(); } catch { return false; } }

export function textOf(path: string): string | undefined {
  try {
    const s = lstatSync(path);
    if (!s.isFile() || s.size > MERGE_BYTES_MAX) return undefined;
    const bytes = readFileSync(path);
    return isUtf8(bytes) && !bytes.includes(0) ? bytes.toString() : undefined;
  } catch { return undefined; }
}

const isLink = (path: string): boolean => { try { return lstatSync(path).isSymbolicLink(); } catch { return false; } };

export function leadsOutside(folder: string, rel: string): boolean {
  const parts = dirname(rel).split(sep);
  return parts.some((_, i) => isLink(join(folder, ...parts.slice(0, i + 1))));
}

function walk(root: string, most: number): Map<string, Found> | undefined {
  const files = new Map<string, Found>(), waiting = [root];
  for (let at = 0; at < waiting.length; at++) {
    if (at > FOLDERS_MAX) return undefined;
    const folder = waiting[at]!;
    if (at > 0 && existsSync(join(folder, ".git"))) continue;
    try {
      const open = opendirSync(folder);
      try {
        for (let entry = open.readSync(); entry; entry = open.readSync()) {
          const path = join(folder, entry.name);
          if (entry.isDirectory()) { if (!NOT_WALKED.has(entry.name)) waiting.push(path); continue; }
          const file = entry.isFile() ? found(path) : undefined;
          if (file) files.set(relative(root, path), file);
          if (files.size > most) return undefined;
        }
      } finally { open.closeSync(); }
    } catch { if (at === 0) return undefined; }
  }
  return files;
}

export class FolderCopies {
  constructor(private readonly dir: string, private readonly home: string = homedir()) {}

  whole(folder: string): string | undefined {
    if (holds(folder, this.home)) return undefined;
    const files = walk(folder, FILES_MAX);
    if (!files || [...files.values()].reduce((sum, f) => sum + (f.size > FILE_MAX ? 0 : f.size), 0) > BYTES_MAX) return undefined;
    return this.#note({ whole: true, files: Object.fromEntries([...files].map(([rel, file]) => [rel, file.size > FILE_MAX ? NOT_COPIED : this.#copy(join(folder, rel), file)])) });
  }

  withFile(id: string | undefined, folder: string, path: string): string {
    const kept = id === undefined ? { whole: false, files: {} } : this.#read(id), file = found(path);
    return this.#note({ ...kept, files: { ...kept.files, [relative(folder, path)]: !file ? NOT_THERE : file.size > BYTES_MAX ? NOT_COPIED : this.#copy(path, file) } });
  }

  has(id: string, folder: string, path: string): boolean {
    if (!holds(folder, path)) return false;
    const kept = this.#read(id), rel = relative(folder, path), copy = kept.files[rel];
    return copy !== undefined ? copy !== NOT_COPIED : kept.whole && walked(rel);
  }

  paths(id: string, folder: string): string[] {
    const kept = this.#read(id);
    return kept.whole ? [folder, ...Object.keys(kept.files).filter((rel) => !walked(rel)).map((rel) => join(folder, rel))] : Object.keys(kept.files).map((rel) => join(folder, rel));
  }

  again(id: string, folder: string): string | undefined {
    const kept = this.#read(id);
    if (kept.whole) return this.whole(folder);
    return Object.keys(kept.files).reduce<string | undefined>((next, rel) => this.withFile(next, folder, join(folder, rel)), undefined);
  }

  between(from: string, to: string): FileChange[] {
    const a = this.#read(from), b = this.#read(to), changes: FileChange[] = [];
    const copyIn = (kept: Kept, rel: string): string | undefined => kept.files[rel] ?? (kept.whole && walked(rel) ? NOT_THERE : undefined);
    for (const rel of new Set([...Object.keys(a.files), ...Object.keys(b.files)])) {
      const was = copyIn(a, rel), is = copyIn(b, rel);
      if (was === undefined || is === undefined || was === is || was === NOT_COPIED) continue;
      if (was === NOT_THERE) changes.push({ path: rel, change: "remove" });
      else if (is === NOT_COPIED) changes.push({ path: rel, change: "revert" });
      else if (is === NOT_THERE) changes.push({ path: rel, change: "recreate" });
      else if (!this.#same(was, this.#fileOf(is))) changes.push({ path: rel, change: "revert" });
    }
    return changes;
  }

  diff(id: string, folder: string): Compared {
    const kept = this.#read(id), changes: FileChange[] = [], large: string[] = [];
    const isNew = (path: string, size: number): void => { if (size > FILE_MAX) large.push(path); else changes.push({ path, change: "remove" }); };
    for (const [rel, copy] of Object.entries(kept.files)) {
      if (copy === NOT_COPIED) continue;
      const now = found(join(folder, rel));
      if (copy === NOT_THERE) { if (now) isNew(rel, now.size); }
      else if (!now) changes.push({ path: rel, change: "recreate" });
      else if (now.key !== copy && !this.#same(copy, join(folder, rel))) changes.push({ path: rel, change: "revert" });
    }
    if (kept.whole) for (const [rel, file] of walk(folder, NEW_FILES_MAX) ?? []) if (!(rel in kept.files)) isNew(rel, file.size);
    return { changes, large };
  }

  apply(id: string, folder: string, changes: readonly FileChange[]): string[] {
    const kept = this.#read(id), failed: string[] = [];
    for (const { path, change } of changes) {
      const target = join(folder, path);
      try {
        if (leadsOutside(folder, path)) { failed.push(target); continue; }
        if (change === "remove") rmSync(target, { force: true });
        else { mkdirSync(dirname(target), { recursive: true }); this.#putBack(kept.files[path]!, target); }
      } catch { failed.push(target); }
    }
    return failed;
  }

  keepOnly(ids: ReadonlySet<string>): void {
    const used = new Set([...ids].flatMap((id) => [`${id}.json`, ...Object.values(this.#read(id).files)]));
    let names: string[];
    try { names = readdirSync(this.dir); } catch { return; }
    for (const name of names) if (!used.has(name)) rmSync(join(this.dir, name), { force: true });
  }

  text(id: string, path: string): string | undefined {
    const copy = this.#read(id).files[path];
    return copy === undefined || copy === NOT_THERE || copy === NOT_COPIED ? undefined : textOf(this.#fileOf(copy));
  }

  #putBack(copy: string, target: string): void {
    const beside = `${target}.navvied-${crypto.randomUUID().slice(0, 8)}`;
    try { copyFileSync(this.#fileOf(copy), beside, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE); replaceFile(beside, target); }
    catch (e) { rmSync(beside, { force: true }); throw e; }
  }

  #fileOf(copy: string): string { return join(this.dir, copy); }

  #same(copy: string, path: string): boolean {
    try { return lstatSync(this.#fileOf(copy)).size === lstatSync(path).size && readFileSync(this.#fileOf(copy)).equals(readFileSync(path)); } catch { return false; }
  }

  #copy(path: string, file: Found): string {
    if (existsSync(this.#fileOf(file.key))) return file.key;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    try { copyFileSync(path, this.#fileOf(file.key), constants.COPYFILE_FICLONE); return file.key; } catch { return NOT_COPIED; }
  }

  #read(id: string): Kept { return readState<Kept>(join(this.dir, `${id}.json`), isKept) ?? { whole: false, files: {} }; }

  #note(kept: Kept): string {
    const text = JSON.stringify(kept), id = Bun.hash(text).toString(36), file = join(this.dir, `${id}.json`);
    if (!existsSync(file)) { mkdirSync(this.dir, { recursive: true, mode: 0o700 }); writeAtomically(file, text, { durable: false }); }
    return id;
  }
}
