import { closeSync, existsSync, openSync, readdirSync, readSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { homeFrom } from "./where.ts";

export const INSTRUCTION_FILE = "NAVVIED.md";
export const LOCAL_INSTRUCTION_FILE = "NAVVIED.local.md";
export const INSTRUCTION_FILES: readonly string[] = [INSTRUCTION_FILE];
export const RULES_DIR = join(".navvied", "rules");
export const IMPORT_DEPTH = 5;
export const INSTRUCTION_BYTES_MOST = 32 * 1024;
const OWN_RULES = join(RULES_DIR, "*.md");
export const RULE_FILES_MOST = 64;
export const ONLY_BY_PATHS = "?";
export const FIRST_THERE = "|";
const RULE_GLOB = /[*?[{]/;
const PATH_KEYS = ["paths", "globs", "applyTo"];
const EVERY_FILE: ReadonlySet<string> = new Set(["**", "**/*"]);

const PERSONAL_HEADING = "Your personal instructions";
const LOADED_LINE = (labels: readonly string[]): string => `Instruction files loaded: ${labels.join(", ")}.`;
const NONE_LINE = (cwd: string, home: string): string => `No ${INSTRUCTION_FILE} yet; a new one goes in ${projectRootOf(cwd, home)}.`;
const REFUSED_LINE = (refused: readonly Refused[]): string => (refused.length ? ` Not loaded: ${refused.map((r) => `${r.file} (${r.why})`).join(", ")}.` : "");
const CUT_LINE = (cut: readonly Cut[]): string => (cut.length ? ` Cut to fit ${INSTRUCTION_BYTES_MOST / 1024} KiB: ${cut.map((c) => `${c.label} ${c.from ? `from line ${c.from}` : "whole"}`).join(", ")}. Read them with Read.` : "");
const OUT_OF_PROJECT = "it leads outside the project";
export const NOT_TRUSTED = "this folder is not trusted";
const OWN_FOLDER = ".navvied";
export const ownsTheName = (file: string): boolean => { const parts = file.split(/[\\/]/); const last = parts.at(-1) ?? ""; return last === INSTRUCTION_FILE || last === LOCAL_INSTRUCTION_FILE || parts.includes(OWN_FOLDER); };
const SECTION_BREAK = /\n(?=#{1,6}\s)|\n\s*\n/;
const sectionKey = (section: string): string => section.replace(/\s+/g, " ").trim();
export type TrustedAt = (dir: string) => boolean;
const EVERYWHERE: TrustedAt = () => true;
const NOWHERE: TrustedAt = () => false;
export const OUT_OF_HOME = "it leads outside your home and navvied folders";
const OTHER_PROJECT_FILE = "a project instruction file";
const OTHER_PERSONAL_FILE = "a personal instruction file";
const IMPORT = /(^|\s)@([^\s@]+)/g;
const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

interface Part { label: string; text: string; heading?: string }
interface Cut { label: string; from?: number }

interface Read { text: string; over: boolean }

function readCapped(path: string): Read | undefined {
  try {
    if (!statSync(path).isFile()) return undefined;
    const buffer = Buffer.alloc(INSTRUCTION_BYTES_MOST + 1), file = openSync(path, "r");
    let size: number;
    try { size = readSync(file, buffer, 0, buffer.length, 0); } finally { closeSync(file); }
    const over = size > INSTRUCTION_BYTES_MOST, whole = buffer.subarray(0, Math.min(size, INSTRUCTION_BYTES_MOST)).toString("utf8");
    const lastLine = whole.lastIndexOf("\n"), text = (over ? (lastLine > 0 ? whole.slice(0, lastLine) : whole.replace(/\uFFFD+$/, "")) : whole).trim();
    return text ? { text, over } : undefined;
  } catch { return undefined; }
}

export const projectDirs = (cwd: string, home: string = homeFrom()): string[] => {
  const start = resolve(cwd), top = resolve(home), dirs: string[] = [];
  for (let dir = start; !inside(dir, top); dir = dirname(dir)) {
    dirs.unshift(dir);
    if (existsSync(join(dir, ".git"))) return dirs;
    if (dirname(dir) === dir) break;
  }
  return [start];
};

export const projectRootOf = (cwd: string, home: string = homeFrom()): string => projectDirs(cwd, home)[0]!;

const inside = (dir: string, path: string): boolean => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

const shown = (cwd: string, path: string): string => relative(resolve(cwd), path).replace(/\\/g, "/");
const fromHome = (path: string, home: string): string => (inside(home, path) ? `~/${shown(home, path)}` : path);

const realOf = (path: string): string | undefined => { try { return realpathSync(path); } catch { return undefined; } };
const realFile = (path: string): string | undefined => { const real = realOf(path); try { return real !== undefined && statSync(real).isFile() ? real : undefined; } catch { return undefined; } };

export const within = (path: string, roots: readonly string[]): string | undefined => {
  const real = realOf(path);
  return real && roots.some((root) => { const realRoot = realOf(root); return realRoot !== undefined && inside(realRoot, real); }) ? real : undefined;
};


const importTarget = (target: string, from: string, home: string): string => (target.startsWith("~/") ? join(home, target.slice(2)) : isAbsolute(target) ? target : join(from, target));

export interface Layer { roots: readonly string[]; why: string; other: string }
export interface Refused { file: string; why: string }

export const personalLayer = (home: string, ...folders: readonly string[]): Layer => ({ roots: [home, ...folders], why: OUT_OF_HOME, other: OTHER_PERSONAL_FILE });

class Reading {
  readonly parts: Part[] = [];
  readonly refused: Refused[] = [];
  readonly cut: Cut[] = [];
  #over = false;
  readonly project: Layer;
  readonly #sections = new Set<string>();
  readonly #heldNames: string[] = [];
  readonly #files = new Set<string>();

  readonly #real: { cwd: string; root: string; home: string };

  constructor(readonly cwd: string, readonly root: string, readonly home: string, readonly trustedAt: TrustedAt) {
    this.project = { roots: [root], why: OUT_OF_PROJECT, other: OTHER_PROJECT_FILE };
    this.#real = { cwd: realOf(cwd) ?? resolve(cwd), root: realOf(root) ?? resolve(root), home: realOf(home) ?? resolve(home) };
  }

  get held(): string[] { return [...this.#heldNames]; }

  #held(real: string, layer: Layer): boolean {
    if (layer !== this.project || this.trustedAt(dirname(real))) return false;
    this.#hold(real);
    return true;
  }

  #hold(path: string): void {
    const named = this.#named(resolve(path)), file = ownsTheName(named) ? named : this.project.other;
    if (!this.#heldNames.includes(named)) this.#heldNames.push(named);
    if (!this.refused.some((r) => r.file === file && r.why === NOT_TRUSTED)) this.refused.push({ file, why: NOT_TRUSTED });
  }

  #named(path: string): string {
    if (inside(this.root, path)) return shown(this.cwd, path);
    const real = realOf(path);
    if (real !== undefined && inside(this.#real.root, real)) return shown(this.#real.cwd, real);
    return inside(this.home, path) || real === undefined || !inside(this.#real.home, real) ? fromHome(path, this.home) : fromHome(real, this.#real.home);
  }

  #allowed(path: string, layer: Layer, unnamed = false): string | undefined {
    const real = realFile(path);
    if (real === undefined) return undefined;
    if (within(real, layer.roots) !== undefined) return real;
    const file = unnamed ? layer.other : this.#named(resolve(path));
    if (!this.refused.some((r) => r.file === file)) this.refused.push({ file, why: layer.why });
    return undefined;
  }

  #withImports(text: string, from: string, layer: Layer, depth: number, unnamed: boolean): string {
    return text.replace(IMPORT, (whole, space: string, target: string) => {
      const path = this.#allowed(importTarget(target, from, this.home), layer, unnamed);
      if (path === undefined) return whole;
      if (this.#files.has(path)) return space;
      if (this.#held(path, layer)) return whole;
      const found = depth < IMPORT_DEPTH ? readCapped(path) : undefined;
      if (found === undefined) return whole;
      this.#files.add(path);
      if (found.over) this.#over = true;
      return space + this.#withImports(found.text, dirname(path), layer, depth + 1, unnamed);
    });
  }

  #text(path: string, layer: Layer, unnamed = false, applies: (raw: string) => boolean = () => true): string | undefined {
    const real = this.#allowed(path, layer, unnamed);
    if (real === undefined || this.#files.has(real)) return undefined;
    const raw = readCapped(real);
    if (raw === undefined || !applies(raw.text)) return undefined;
    this.#files.add(real);
    if (this.#held(real, layer)) return undefined;
    if (raw.over) this.#over = true;
    const sections = this.#withImports(raw.text, dirname(real), layer, 0, unnamed).trim().split(SECTION_BREAK).map((section) => ({ section, key: sectionKey(section) }));
    const fresh = sections.filter(({ key }) => key && !this.#sections.has(key)).map(({ section }) => section);
    for (const { key } of sections) if (key) this.#sections.add(key);
    return fresh.length ? fresh.join("\n\n").trim() : undefined;
  }

  add(label: string, path: string, o: { body?: (text: string) => string; unnamed?: boolean; applies?: (raw: string) => boolean } = {}): void {
    this.#over = false;
    const text = this.#text(path, this.project, o.unnamed, o.applies);
    const body = text === undefined ? "" : (o.body ?? ((t: string) => t))(text).trim();
    if (body) this.#push({ label, text: body });
  }

  merge(label: string, paths: readonly string[], heading?: string, layer: Layer = this.project): void {
    this.#over = false;
    const texts = paths.flatMap((path) => this.#text(path, layer, basename(path) !== INSTRUCTION_FILE) ?? []);
    if (texts.length) this.#push({ label, text: texts.join("\n\n"), ...(heading ? { heading } : {}) });
  }

  #push(part: Part): void {
    const same = this.parts.find((p) => p.label === part.label && p.heading === part.heading);
    if (same) same.text = `${same.text}\n\n${part.text}`;
    else this.parts.push(part);
    if (this.#over) this.cut.push({ label: part.label, from: (same ?? part).text.split("\n").length + 1 });
    this.#over = false;
  }

  ownName(dir: string): string { return shown(this.cwd, join(dir, INSTRUCTION_FILE)) || INSTRUCTION_FILE; }

  folder(dir: string, names: readonly string[]): void {
    this.merge(this.ownName(dir), names.map((name) => firstThere(dir, name)));
    this.add(shown(this.cwd, join(dir, LOCAL_INSTRUCTION_FILE)), join(dir, LOCAL_INSTRUCTION_FILE));
  }
}

export function touchedFolders(root: string, chain: readonly string[], touched: readonly string[]): string[] {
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
  const key = (l: string): string | undefined => PATH_KEYS.find((k) => new RegExp(`^${k}\\s*:`).test(l));
  const at = lines.findIndex((l) => key(l) !== undefined);
  if (at < 0) return [];
  const unquote = (v: string): string => v.trim().replace(/^["']|["']$/g, "");
  const inline = lines[at]!.replace(/^[A-Za-z]+\s*:/, "").trim();
  if (inline) return inline.replace(/^\[|\]$/g, "").split(",").map(unquote).filter(Boolean);
  const list: string[] = [];
  for (const line of lines.slice(at + 1)) { const m = /^\s*-\s*(.+)$/.exec(line); if (!m) break; list.push(unquote(m[1]!)); }
  return list;
}

export function matchedBy(root: string, touched: readonly string[], globs: readonly string[]): boolean {
  const files = touched.map((f) => resolve(f)).filter((f) => inside(root, f)).map((f) => relative(root, f).replace(/\\/g, "/"));
  return files.some((f) => globs.some((g) => new Bun.Glob(g).match(f)));
}

const firstThere = (dir: string, name: string): string => {
  const options = name.split(FIRST_THERE).map((n) => join(dir, n));
  return options.find((path) => existsSync(path)) ?? options.at(-1)!;
};

function appliesNow(root: string, touched: readonly string[], onlyByPaths: boolean): (raw: string) => boolean {
  return (raw) => {
    const front = FRONT_MATTER.exec(raw), globs = front ? pathsOf(front[1]!) : [];
    if (!globs.length) return !onlyByPaths;
    return globs.some((g) => EVERY_FILE.has(g)) || matchedBy(root, touched, globs);
  };
}

function rules(reading: Reading, root: string, touched: readonly string[], given: string): void {
  const onlyByPaths = given.startsWith(ONLY_BY_PATHS), pattern = onlyByPaths ? given.slice(ONLY_BY_PATHS.length) : given;
  const dir = join(root, dirname(pattern)), own = pattern === OWN_RULES, matches = new Bun.Glob(basename(pattern));
  let names: string[];
  try { names = readdirSync(dir).filter((n) => matches.match(n)).sort().slice(0, RULE_FILES_MOST); } catch { return; }
  for (const name of names) {
    const path = join(dir, name);
    reading.add(own ? shown(reading.cwd, path) : reading.ownName(root), path, { body: (text) => text.replace(FRONT_MATTER, ""), unnamed: !own, applies: appliesNow(root, touched, onlyByPaths) });
  }
}

function fitted(parts: readonly Part[]): { kept: Part[]; cut: Cut[] } {
  const kept: Part[] = [], cut: Cut[] = [];
  let room = INSTRUCTION_BYTES_MOST;
  for (const part of parts) {
    const size = Buffer.byteLength(part.text);
    if (size <= room) { kept.push(part); room -= size; continue; }
    const lines = part.text.split("\n");
    let fit = 0, used = 0;
    while (fit < lines.length && used + Buffer.byteLength(lines[fit]!) + (fit ? 1 : 0) <= room) used += Buffer.byteLength(lines[fit++]!) + (fit > 1 ? 1 : 0);
    if (fit) kept.push({ ...part, text: lines.slice(0, fit).join("\n") });
    cut.push(fit ? { label: part.label, from: fit + 1 } : { label: part.label });
    room = 0;
  }
  return { kept, cut };
}

function read(cwd: string, userDir: string | undefined, names: readonly string[], touched: readonly string[], userFiles: readonly string[], home: string, trustedAt: TrustedAt): Reading {
  const chain = projectDirs(cwd, home);
  const reading = new Reading(cwd, chain[0]!, home, trustedAt);
  if (userDir) reading.merge(fromHome(join(userDir, INSTRUCTION_FILE), home), [join(userDir, INSTRUCTION_FILE), ...userFiles], PERSONAL_HEADING, personalLayer(home, userDir));
  const files = names.filter((n) => !RULE_GLOB.test(n)), ruleSets = [OWN_RULES, ...names.filter((n) => RULE_GLOB.test(n))];
  for (const dir of chain) reading.folder(dir, files);
  for (const dir of touchedFolders(chain[0]!, chain, touched)) reading.folder(dir, files);
  for (const pattern of ruleSets) rules(reading, chain[0]!, touched, pattern);
  return reading;
}

export function instructionFiles(cwd: string, userDir?: string, names: readonly string[] = INSTRUCTION_FILES, touched: readonly string[] = [], userFiles: readonly string[] = [], home: string = homeFrom(), trustedAt: TrustedAt = EVERYWHERE): string[] {
  return read(cwd, userDir, names, touched, userFiles, home, trustedAt).parts.map((p) => p.label);
}

export const heldInstructionFiles = (cwd: string, names: readonly string[] = INSTRUCTION_FILES, touched: readonly string[] = [], home: string = homeFrom()): string[] => read(cwd, undefined, names, touched, [], home, NOWHERE).held;

export function loadInstructions(cwd: string, userDir?: string, memory?: string, names: readonly string[] = INSTRUCTION_FILES, touched: readonly string[] = [], userFiles: readonly string[] = [], home: string = homeFrom(), trustedAt: TrustedAt = EVERYWHERE): string {
  const reading = read(cwd, userDir, names, touched, userFiles, home, trustedAt), { parts, refused, cut: overSize } = reading;
  const { kept: found, cut } = fitted(parts);
  const index = ((parts.length ? LOADED_LINE(parts.map((p) => p.label)) : reading.held.length ? "" : NONE_LINE(cwd, home)) + REFUSED_LINE(refused) + CUT_LINE([...overSize, ...cut])).trim();
  return [index, ...found.map((p) => `# ${p.heading ?? `Instructions from ${p.label}`}\n${p.text}`), ...(memory ? [memory] : [])].join("\n\n");
}
