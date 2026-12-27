import { lstatSync, readdirSync, readlinkSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { settle } from "./sandbox/policy.ts";

export interface OwnSeed { path: string; text?: string }
export interface OwnFolders { folders: readonly string[]; paths: readonly string[]; seeds: readonly OwnSeed[]; masked: readonly string[]; open: readonly string[]; shown: readonly string[] }

const LINKS_FOLLOWED = 40;
const FILES_LOOKED_AT = 20_000;
export const CASE_BLIND: ReadonlySet<NodeJS.Platform> = new Set(["darwin", "win32"]);

export function landing(path: string): string {
  let at = path;
  for (let hops = 0; hops < LINKS_FOLLOWED; hops++) {
    try { if (!lstatSync(at).isSymbolicLink()) break; at = resolve(dirname(at), readlinkSync(at)); } catch { break; }
  }
  return settle(at);
}

const below = (dir: string, path: string): boolean => { const r = relative(dir, path); return r === "" || (!r.startsWith("..") && !isAbsolute(r)); };

export function ownedBy(path: string, own: OwnFolders, platform: NodeJS.Platform = process.platform): boolean {
  const spelled = (p: string): string => (CASE_BLIND.has(platform) ? p.toLowerCase() : p);
  const at = spelled(landing(path));
  return (own.folders.some((f) => below(spelled(landing(f)), at)) || own.paths.some((f) => below(spelled(landing(f)), at))) && !own.open.some((o) => below(spelled(landing(o)), at));
}

const fileOf = (path: string): { dev: number; ino: number; nlink: number } | undefined => { try { const s = statSync(path); return s.isFile() ? s : undefined; } catch { return undefined; } };

const NOT_WALKED: ReadonlySet<string> = new Set(["node_modules"]);
const INDEX_KEPT_MS = 30_000;

function* filesUnder(dir: string, skip: readonly string[]): Generator<string> {
  const queue = [dir];
  let files = 0;
  for (let seen = 0; seen < queue.length && files < FILES_LOOKED_AT; seen++) {
    let entries: import("node:fs").Dirent[];
    try { entries = readdirSync(queue[seen]!, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const path = join(queue[seen]!, e.name);
      if (e.isDirectory() && !NOT_WALKED.has(e.name) && !skip.some((o) => below(o, path))) queue.push(path);
      else if (e.isFile() && ++files <= FILES_LOOKED_AT) yield path;
    }
  }
}

const indexes = new Map<string, { at: number; keys: ReadonlySet<string> }>();
const keyOf = (s: { dev: number; ino: number }): string => `${s.dev}:${s.ino}`;

function ownFileKeys(own: OwnFolders, now: number): ReadonlySet<string> {
  const name = JSON.stringify([own.folders, own.paths, own.open]), known = indexes.get(name);
  if (known && now - known.at < INDEX_KEPT_MS) return known.keys;
  const keys = new Set<string>();
  for (const file of [...own.folders, ...own.paths].flatMap((f) => (fileOf(f) ? [f] : [...filesUnder(f, own.open)]))) { const s = fileOf(file); if (s) keys.add(keyOf(s)); }
  indexes.set(name, { at: now, keys });
  return keys;
}

export function sharesAnOwnFile(path: string, own: OwnFolders, now: number = Date.now()): boolean {
  const target = fileOf(landing(path));
  return target !== undefined && target.nlink > 1 && ownFileKeys(own, now).has(keyOf(target));
}
