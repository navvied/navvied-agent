import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { BROWSER_PROFILES, SECRET_DIRS, SECRET_FILES, isSecretPath } from "../secret-stores.ts";

export interface Setting { on: boolean; network: boolean }
export const DEFAULT_SETTING: Setting = { on: true, network: true };

export type RebuiltEntry = { path: string; as: "rw" | "ro" } | { path: string; as: "link"; target: string } | { path: string; as: "empty"; source: string };
export interface Rebuilt { dir: string; entries: RebuiltEntry[] }
export interface Plan { writable: string[]; readOnly: string[]; masked: string[]; anchored: string[]; shown: string[]; reopened: string[]; rebuilt: Rebuilt[]; guarded: string[]; hiddenDirs: string[]; hiddenFiles: string[] }

export interface PlanInput {
  root: string;
  home: string;
  cacheHome?: string;
  tmp: readonly string[];
  extra?: readonly string[];
  hide?: readonly string[];
  protect?: readonly string[];
  readOnly?: readonly string[];
  masked?: readonly string[];
  shown?: readonly string[];
  guarded?: readonly string[];
  rebuilt?: readonly Rebuilt[];
}

const CACHES = [".cache", ".npm", ".bun", ".cargo", ".gradle", ".m2", ".nuget", ".deno", ".yarn", ".pnpm-store", ".local/share/pnpm", "go/pkg", "Library/Caches", "AppData/Local/npm-cache"];

const real = (p: string): string | undefined => { try { return realpathSync.native(p); } catch { return undefined; } };

export const within = (root: string, path: string): boolean => { const r = relative(root, path); return r === "" || (!r.startsWith("..") && !isAbsolute(r)); };

function envFilesAbove(root: string, home: string): string[] {
  const found: string[] = [];
  const dirs = new Set<string>([home]);
  for (let d = dirname(root); d !== dirname(d); d = dirname(d)) dirs.add(d);
  for (const dir of dirs) {
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const name of names) if (name.startsWith(".env") && isSecretPath(`/${name}`)) found.push(join(dir, name));
  }
  return found;
}

export function planFor(i: PlanInput): Plan {
  const root = real(i.root) ?? resolve(i.root);
  const home = real(i.home) ?? i.home;
  const writable = new Set<string>();
  const add = (p: string | undefined): void => { const r = p && real(p); if (r && r !== "/" && r !== dirname(r)) writable.add(r); };
  add(root);
  for (const t of i.tmp) add(t);
  for (const c of CACHES) add(join(i.cacheHome ?? home, c));
  for (const e of i.extra ?? []) add(e);
  const writeRoots = [...writable].filter((w) => ![...writable].some((o) => o !== w && within(o, w)));

  const dirs = new Set<string>(), files = new Set<string>();
  const hide = (path: string, evenInRoot = false): void => {
    const r = real(path);
    if (!r || (!evenInRoot && within(r, root))) return;
    try { (lstatSync(r).isDirectory() ? dirs : files).add(r); } catch { }
  };
  for (const name of [...SECRET_DIRS, ...BROWSER_PROFILES]) if (existsSync(join(home, name))) hide(join(home, name));
  for (const name of SECRET_FILES) if (existsSync(join(home, name))) hide(join(home, name));
  for (const f of envFilesAbove(root, home)) hide(f);
  for (const h of i.hide ?? []) hide(h);
  for (const p of i.protect ?? []) hide(p, true);
  const readOnly = [...new Set([...(i.readOnly ?? [])].flatMap((d) => real(d) ?? []))], masked = [...new Set((i.masked ?? []).flatMap((d) => real(d) ?? []))];
  const locked = [...readOnly, ...masked], inMasked = (p: string): boolean => masked.some((m) => within(m, p));
  const reopened = [...writable].filter((w) => locked.some((d) => w !== d && within(d, w)));
  const anchored = [...new Set(locked.flatMap((d) => foldersBetween(writeRoots.find((w) => w !== d && within(w, d)), d)))].filter((a) => !locked.includes(a));
  const shown = [...new Set((i.shown ?? []).flatMap((d) => real(d) ?? []))].filter(inMasked);
  return { writable: writeRoots, readOnly, masked, anchored, shown, reopened, rebuilt: [...(i.rebuilt ?? [])], guarded: [...new Set(i.guarded ?? [])], hiddenDirs: [...dirs].filter((d) => !inMasked(d)), hiddenFiles: [...files].filter((f) => !inMasked(f)) };
}

const foldersBetween = (top: string | undefined, dir: string): string[] => {
  const out: string[] = [];
  if (top === undefined) return out;
  for (let at = dirname(dir); at !== top && within(top, at); at = dirname(at)) out.unshift(at);
  return out;
};

export function settle(path: string): string {
  let rest = "";
  let head = resolve(path);
  while (!existsSync(head) && head !== dirname(head)) { rest = join(head.slice(dirname(head).length + 1), rest); head = dirname(head); }
  return join(real(head) ?? head, rest);
}

const rebuiltAllows = (plan: Plan, p: string): boolean | undefined => {
  const dir = plan.rebuilt.find((r) => within(r.dir, p));
  return dir && dir.entries.some((e) => e.as === "rw" && within(e.path, p));
};
export const allowsWrite = (plan: Plan, path: string): boolean => { const p = settle(path); return (rebuiltAllows(plan, p) ?? ((plan.writable.some((w) => within(w, p)) && ![...plan.readOnly, ...plan.masked, ...plan.guarded].some((d) => within(d, p))) || plan.reopened.some((w) => within(w, p)))) && !isHidden(plan, p); };
export const isHidden = (plan: Plan, path: string): boolean => { const p = settle(path); return plan.hiddenDirs.some((d) => within(d, p)) || plan.hiddenFiles.includes(p) || (plan.masked.some((m) => within(m, p)) && ![...plan.reopened, ...plan.shown].some((w) => within(w, p))); };
