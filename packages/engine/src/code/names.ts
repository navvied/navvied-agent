import { readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import type { Repository } from "../repository.ts";
import { turns } from "../turns.ts";
import { listFiles } from "../tools/file-list.ts";
import { shownText } from "../tools/text-file.ts";
import type { Fault, Place } from "./server.ts";

const FAMILIES: readonly (readonly string[])[] = [
  [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".svelte", ".astro"], [".py", ".pyi", ".ipynb"], [".go"], [".rs"], [".java", ".kt", ".kts", ".scala", ".groovy"], [".c", ".h", ".cc", ".cpp", ".cxx", ".hpp", ".hh", ".m", ".mm", ".ino"],
  [".cs", ".fs", ".vb"], [".php"], [".rb", ".rake"], [".swift"], [".dart"], [".lua"], [".sh", ".bash", ".zsh"], [".pl", ".pm"], [".ex", ".exs"], [".erl", ".hrl"], [".hs"], [".ml", ".mli"], [".jl"], [".r"], [".zig"], [".nim"], [".clj", ".cljs", ".cljc"], [".sql"], [".sol"], [".ps1", ".psm1"], [".gd"], [".tf"],
];
const NEAR_IS_ENOUGH = new Set([".go", ".java", ".kt", ".scala", ".cs", ".swift", ".php", ".rb", ".dart", ".sol", ".tf", ".gd"]);
const FILE_MOST_BYTES = 1_000_000;
const FILES_MOST = 20_000;
const REMOVED_MOST = 10;
const NAME_LEAST = 3;

const NAME = "([\\p{L}_$][\\p{L}\\p{N}_$]*[?!]?)";
const LED = new RegExp(`^(\\s*)(?:(?:export|default|pub(?:\\([^)]*\\))?|public|private|protected|internal|static|final|abstract|sealed|open|override|async|inline|virtual|unsafe|extern|partial|data|suspend|local|global|const|readonly|declare|lazy|mutating|@\\w+)\\s+)*(function\\*?|func|fn|fun|def|defp|defmacro|defmodule|defn|defun|sub|proc|procedure|class|struct|interface|trait|enum|type|typealias|record|protocol|module|namespace|object|union|macro_rules!|contract|modifier|event|extension|mixin|actor|let|var|val|const|static)\\s+(?:\\([^)]*\\)\\s*|self\\.|&|\\*|mut\\s+)?${NAME}`, "u");
const C_LIKE = new RegExp(`^(\\s*)(?!(?:return|else|new|throw|await|yield|case|goto|delete|if|while|for|switch|catch|using|do)\\b)(?:[\\p{L}_][\\p{L}\\p{N}_]*(?:<[^;{}()]*>)?(?:::|\\.)?[\\s*&\\[\\]?]*)+?[\\s*&](?:[\\p{L}_][\\p{L}\\p{N}_]*::)*${NAME}\\s*\\([^;]*\\)?[^;]*\\{?\\s*$`, "u");
const SHELL = new RegExp(`^(\\s*)${NAME}\\s*\\(\\)\\s*\\{?`, "u");
const AT_THE_EDGE = new RegExp(`^()${NAME}\\s*(?::[^=]+)?(?:=|<-)(?!=)`, "u");
const CREATED = new RegExp(`^(\\s*)create\\s+(?:or\\s+replace\\s+)?(?:temp(?:orary)?\\s+)?(?:table|view|function|procedure|index|type|trigger)\\s+(?:if\\s+not\\s+exists\\s+)?["\`]?${NAME}`, "iu");
const ONLY_AT_THE_EDGE = new Set(["let", "var", "val", "const", "static"]);
const C_LIKE_KINDS = new Set([".java", ".c", ".h", ".cc", ".cpp", ".cxx", ".hpp", ".hh", ".m", ".mm", ".ino", ".cs", ".dart", ".groovy", ".sol"]);
const EDGE_KINDS = new Set([".py", ".pyi", ".rb", ".r", ".jl", ".sh", ".bash", ".zsh", ".lua", ".ex", ".exs", ".nim", ".ps1"]);
const COMMENT = /^\s*(?:\/\/|#(?!\[|include|define)|--|\*|\/\*|;;|%|"""|''')/;

export const isNearEnough = (file: string): boolean => NEAR_IS_ENOUGH.has(kindOf(file));
const kindOf = (file: string): string => extname(file).toLowerCase();
const familyOf = (file: string): readonly string[] | undefined => FAMILIES.find((f) => f.includes(kindOf(file)));
export const isCode = (file: string): boolean => familyOf(file) !== undefined;

export function definedIn(file: string, text: string): Place[] {
  const ext = kindOf(file), out: Place[] = [];
  text.split("\n").forEach((line, i) => {
    if (line.length > 500 || COMMENT.test(line)) return;
    const typed = C_LIKE_KINDS.has(ext) ? C_LIKE.exec(line) : null;
    if (typed) { out.push({ file, line: i + 1, name: typed[2]!, kind: "function" }); return; }
    const led = LED.exec(line);
    if (led) { if (!ONLY_AT_THE_EDGE.has(led[2]!) || !led[1]) out.push({ file, line: i + 1, name: led[3]!, kind: led[2]! }); return; }
    const other = ext === ".sql" ? CREATED.exec(line) : (ext === ".sh" || ext === ".bash" || ext === ".zsh" ? SHELL.exec(line) : null) ?? (EDGE_KINDS.has(ext) ? AT_THE_EDGE.exec(line) : null);
    if (other) out.push({ file, line: i + 1, name: other[2]!, kind: ext === ".sql" ? "table" : AT_THE_EDGE.test(line) ? "value" : "function" });
  });
  return out;
}

const QUOTED = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
const BLOCKS = /("""|''')[\s\S]*?\1|\/\*[\s\S]*?\*\//g;
export const blanked = (text: string): string => text.replace(BLOCKS, (b) => b.replace(/[^\n]/g, ""));
const escapedName = (name: string): string => name.replace(/[$?!]/g, "\\$&");
const bindsItself = (text: string, name: string): boolean => new RegExp(`(?:\\b(?:let|var|val|const|mut|for|as)\\s+(?:mut\\s+)?${escapedName(name)}(?![\\p{L}\\p{N}_$(])|(?<![\\p{L}\\p{N}_$.])${escapedName(name)}\\s*(?::=|=(?![=>])))`, "u").test(text);
const wordsAt = (text: string, name: string, quotedToo = false): { line: number; text: string }[] => {
  const word = new RegExp(`(?<![\\p{L}\\p{N}_$])${escapedName(name)}(?![\\p{L}\\p{N}_$])`, "u");
  return text.includes(name) ? text.split("\n").flatMap((l, i) => (l.length <= 500 && word.test(l) && !COMMENT.test(l) && (quotedToo || word.test(l.replace(QUOTED, ""))) ? [{ line: i + 1, text: l.trim() }] : [])) : [];
};

export const codeText = (path: string): string => { try { return shownText(readFileSync(path)) ?? ""; } catch { return ""; } };
const textOf = (path: string, holding: readonly string[] | undefined): string | undefined => {
  try {
    if (statSync(path).size > FILE_MOST_BYTES) return undefined;
    const bytes = readFileSync(path);
    return holding && !bytes.includes(0) && !holding.some((n) => bytes.includes(n)) ? undefined : shownText(bytes);
  } catch { return undefined; }
};

export class Names {
  constructor(private readonly o: { cwd: string; repository?: Repository | undefined }) {}

  async leftBehind(file: string, before: string, after: string, signal: AbortSignal): Promise<Fault[]> {
    const still = new Set(definedIn(file, after).map((d) => d.name)), gone = [...new Set(definedIn(file, before).map((d) => d.name))].filter((n) => n.length >= NAME_LEAST && !still.has(n)).slice(0, REMOVED_MOST);
    if (!gone.length) return [];
    const out: Fault[] = [], stem = basename(file, extname(file)), here = basename(dirname(file)), found = (name: string, at: string, hits: { line: number; text: string }[]): void => { for (const h of hits) out.push({ file: at, line: h.line, text: `${name}: ${h.text.slice(0, 120)}` }); };
    for (const name of gone) { const code = blanked(after); if (!bindsItself(code, name)) found(name, file, wordsAt(code, name)); }
    const elsewhere = new Set<string>(), used: { path: string; name: string; text: string }[] = [];
    for await (const { path, text } of this.#texts(file, signal, gone)) {
      if (path === file || !gone.some((n) => text.includes(n))) continue;
      const own = new Set(definedIn(path, text).map((d) => d.name)), code = blanked(text), near = this.#mayMean(path, text, file, stem, here);
      for (const name of gone) { if (own.has(name)) elsewhere.add(name); else if (near && text.includes(name) && !bindsItself(code, name)) used.push({ path, name, text: code }); }
    }
    for (const u of used) {
      const hits = wordsAt(u.text, u.name);
      found(u.name, u.path, elsewhere.has(u.name) ? hits.filter((h) => wordsAt(h.text, stem, true).length > 0) : hits);
    }
    return out;
  }

  async relying(file: string, most: number, signal: AbortSignal): Promise<string[]> {
    const stem = basename(file, extname(file)), here = basename(dirname(file)), out: string[] = [];
    for await (const { path, text } of this.#texts(file, signal)) {
      if (out.length >= most) break;
      if (path !== file && this.#mayMean(path, text, file, stem, here)) out.push(path);
    }
    return out;
  }

  async textsIn(folder: string, signal: AbortSignal): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for await (const { path, text } of this.#texts(undefined, signal, undefined, folder)) out.set(path, text);
    return out;
  }

  named(name: string, near: string | undefined, signal: AbortSignal): Promise<Place[]> { return this.namedAny([name], near, signal); }

  async namedAny(names: readonly string[], near: string | undefined, signal: AbortSignal): Promise<Place[]> {
    const out: Place[] = [];
    for await (const { path, text } of this.#texts(near, signal, names)) { if (names.some((n) => text.includes(n))) out.push(...definedIn(path, text).filter((d) => names.includes(d.name))); }
    return out;
  }

  async usesOf(places: readonly Place[], signal: AbortSignal): Promise<Place[][]> {
    const sought = places.map((place) => ({ place, stem: basename(place.file, extname(place.file)), here: basename(dirname(place.file)), out: [] as Place[] }));
    if (!sought.length) return [];
    for await (const { path, text } of this.#texts(places[0]!.file, signal, [...new Set(places.map((p) => p.name))])) {
      for (const { place, stem, here, out } of sought) {
        if (text.includes(place.name) && (path === place.file || this.#mayMean(path, text, place.file, stem, here))) out.push(...wordsAt(text, place.name).map((h) => ({ file: path, line: h.line, name: h.text, kind: "" })));
      }
    }
    return sought.map((s) => s.out);
  }

  #mayMean(path: string, text: string, file: string, stem: string, here: string): boolean {
    if (NEAR_IS_ENOUGH.has(kindOf(file)) && dirname(path) === dirname(file)) return true;
    if (kindOf(file) === ".sql") return true;
    return wordsAt(text, stem, true).length > 0 || (/^(index|mod|main|lib|__init__|init)$/.test(stem) || NEAR_IS_ENOUGH.has(kindOf(file)) ? wordsAt(text, here, true).length > 0 : false);
  }

  async *#texts(near: string | undefined, signal: AbortSignal, holding?: readonly string[], folder = this.o.cwd): AsyncGenerator<{ path: string; text: string }> {
    const turn = turns();
    for (const path of await this.#files(near, signal, folder)) {
      await turn();
      if (signal.aborted) return;
      const text = textOf(path, holding);
      if (text) yield { path, text };
    }
  }

  async #files(near: string | undefined, signal: AbortSignal, folder: string): Promise<string[]> {
    const family = near ? familyOf(near) ?? [] : FAMILIES.flat(), listing = await listFiles(folder, { hidden: false, signal, repository: this.o.repository });
    const top = near ? relative(this.o.cwd, near).split(sep)[0] : "";
    return listing.files.filter((f) => family.includes(kindOf(f))).sort((a, b) => Number(b.startsWith(`${top}/`)) - Number(a.startsWith(`${top}/`))).slice(0, FILES_MOST).map((f) => join(folder, f));
  }
}
