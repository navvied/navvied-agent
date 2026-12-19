import { changeIfPossible, isNumber, isText, listOf, readState, shaped, writeAtomically } from "@navvied/engine";
import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";

export interface Folder { id: string; name: string; path: string; last?: number; current?: boolean }

const MOST_RECENT = 20;
export const real = (path: string): string => { const full = resolve(path); try { return realpathSync(full); } catch { return full; } };
export const folderId = (path: string): string => createHash("sha256").update(real(path)).digest("hex").slice(0, 12);
const isDir = (p: string): boolean => { try { return statSync(p).isDirectory(); } catch { return false; } };

const holdsRecent = shaped({ recent: listOf(shaped({ path: isText, last: isNumber })) });

export class FolderBook {
  constructor(private readonly file: string) {}

  #recent(): { path: string; last: number }[] {
    return readState<{ recent: { path: string; last: number }[] }>(this.file, holdsRecent)?.recent ?? [];
  }

  used(path: string, now = Date.now()): void {
    changeIfPossible(this.file, () => this.#used(path, now));
  }

  #used(path: string, now: number): void {
    const full = real(path);
    const list = [{ path: full, last: now }, ...this.#recent().filter((r) => r.path !== full)].slice(0, MOST_RECENT);
    writeAtomically(this.file, JSON.stringify({ version: 1, recent: list }), { durable: false });
  }

  offered(current: string | undefined, named: readonly string[] = []): Folder[] {
    const out = new Map<string, Folder>();
    const add = (path: string, last?: number): void => {
      const full = real(path);
      if (out.has(full) || !isDir(full)) return;
      out.set(full, { id: folderId(full), name: basename(full) || full, path: full, ...(last ? { last } : {}), ...(current && real(current) === full ? { current: true } : {}) });
    };
    if (current) add(current, Date.now());
    for (const r of this.#recent()) add(r.path, r.last);
    for (const n of named) add(n);
    return [...out.values()];
  }

  resolve(id: string, current: string | undefined, named: readonly string[] = []): string | undefined {
    return this.offered(current, named).find((f) => f.id === id)?.path;
  }
}
