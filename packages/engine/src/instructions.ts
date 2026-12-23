import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";

export const INSTRUCTION_FILE = "NAVVIED.md";
export const LOCAL_INSTRUCTION_FILE = "NAVVIED.local.md";
export const INSTRUCTION_FILES: readonly string[] = [INSTRUCTION_FILE];
export const RULES_DIR = join(".navvied", "rules");
export const IMPORT_DEPTH = 5;

const PERSONAL_HEADING = "Your personal instructions";
const IMPORT = /(^|\s)@([^\s@]+)/g;
const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

interface Part { label: string; text: string; heading?: string }

const readFile = (path: string): string | undefined => {
  try {
    if (!existsSync(path) || !statSync(path).isFile()) return undefined;
    const text = readFileSync(path, "utf8").trim();
    return text || undefined;
  } catch { return undefined; }
};

export const projectDirs = (cwd: string): string[] => {
  const dirs: string[] = [];
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    dirs.unshift(dir);
    if (existsSync(join(dir, ".git")) || dirname(dir) === dir) break;
  }
  return dirs;
};

const inside = (dir: string, path: string): boolean => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

const shown = (cwd: string, path: string): string => relative(resolve(cwd), path).replace(/\\/g, "/");

function withImports(text: string, from: string, read: Set<string>, depth = 0): string {
  return text.replace(IMPORT, (whole, space: string, target: string) => {
    const path = resolve(target.startsWith("~/") ? join(homedir(), target.slice(2)) : join(from, target));
    if (read.has(path)) return space;
    const found = depth < IMPORT_DEPTH ? readFile(path) : undefined;
    if (found === undefined) return whole;
    read.add(path);
    return space + withImports(found, dirname(path), read, depth + 1);
  });
}

class Reading {
  readonly parts: Part[] = [];
  readonly #texts = new Set<string>();
  readonly #files = new Set<string>();

  constructor(readonly cwd: string) {}

  #text(path: string): string | undefined {
    const raw = readFile(path);
    if (raw === undefined || this.#files.has(path)) return undefined;
    this.#files.add(path);
    const text = withImports(raw, dirname(path), this.#files).trim();
    if (!text || this.#texts.has(text)) return undefined;
    this.#texts.add(text);
    return text;
  }

  add(label: string, path: string, body: (text: string) => string = (t) => t, heading?: string): void {
    const text = this.#text(path);
    if (text !== undefined && body(text).trim()) this.parts.push({ label, text: body(text).trim(), ...(heading ? { heading } : {}) });
  }

  folder(dir: string, names: readonly string[]): void {
    const texts = names.flatMap((name) => { const t = this.#text(join(dir, name)); return t === undefined ? [] : [t]; });
    if (texts.length) this.parts.push({ label: shown(this.cwd, join(dir, INSTRUCTION_FILE)) || INSTRUCTION_FILE, text: texts.join("\n\n") });
    this.add(shown(this.cwd, join(dir, LOCAL_INSTRUCTION_FILE)), join(dir, LOCAL_INSTRUCTION_FILE));
  }
}

function touchedFolders(root: string, chain: readonly string[], touched: readonly string[]): string[] {
  const dirs = new Set<string>();
  for (const file of touched) {
    const at = resolve(file);
    if (!inside(root, at)) continue;
    const down: string[] = [];
    for (let dir = dirname(at); inside(root, dir) && !chain.includes(dir); dir = dirname(dir)) down.unshift(dir);
    for (const d of down) dirs.add(d);
  }
  return [...dirs];
}

function pathsOf(front: string): string[] {
  const lines = front.split(/\r?\n/);
  const at = lines.findIndex((l) => /^paths\s*:/.test(l));
  if (at < 0) return [];
  const unquote = (v: string): string => v.trim().replace(/^["']|["']$/g, "");
  const inline = lines[at]!.replace(/^paths\s*:/, "").trim();
  if (inline) return inline.replace(/^\[|\]$/g, "").split(",").map(unquote).filter(Boolean);
  const list: string[] = [];
  for (const line of lines.slice(at + 1)) { const m = /^\s*-\s*(.+)$/.exec(line); if (!m) break; list.push(unquote(m[1]!)); }
  return list;
}

function rules(reading: Reading, root: string, touched: readonly string[]): void {
  const dir = join(root, RULES_DIR);
  let names: string[];
  try { names = readdirSync(dir).filter((n) => n.endsWith(".md")).sort(); } catch { return; }
  const files = touched.map((f) => resolve(f)).filter((f) => inside(root, f)).map((f) => relative(root, f).replace(/\\/g, "/"));
  for (const name of names) {
    const path = join(dir, name);
    const front = FRONT_MATTER.exec(readFile(path) ?? "");
    const globs = front ? pathsOf(front[1]!) : [];
    if (globs.length && !files.some((f) => globs.some((g) => new Bun.Glob(g).match(f)))) continue;
    reading.add(shown(reading.cwd, path), path, (text) => text.replace(FRONT_MATTER, ""));
  }
}

function read(cwd: string, userDir: string | undefined, names: readonly string[], touched: readonly string[]): Part[] {
  const reading = new Reading(cwd);
  if (userDir) reading.add("~/" + INSTRUCTION_FILE, join(userDir, INSTRUCTION_FILE), undefined, PERSONAL_HEADING);
  const chain = projectDirs(cwd);
  for (const dir of chain) reading.folder(dir, names);
  for (const dir of touchedFolders(chain[0]!, chain, touched)) reading.folder(dir, names);
  rules(reading, chain[0]!, touched);
  return reading.parts;
}

export function instructionFiles(cwd: string, userDir?: string, names: readonly string[] = INSTRUCTION_FILES, touched: readonly string[] = []): string[] {
  return read(cwd, userDir, names, touched).map((p) => p.label);
}

export function loadInstructions(cwd: string, userDir?: string, memory?: string, names: readonly string[] = INSTRUCTION_FILES, touched: readonly string[] = []): string | undefined {
  const parts = read(cwd, userDir, names, touched).map((p) => `# ${p.heading ?? `Instructions from ${p.label}`}\n${p.text}`);
  if (memory) parts.push(memory);
  return parts.length ? parts.join("\n\n") : undefined;
}
