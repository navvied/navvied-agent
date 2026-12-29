import { turns } from "../turns.ts";
import { basename, dirname, extname } from "node:path";
import { blanked, definedIn } from "./names.ts";
import type { Place } from "./server.ts";

const SCRIPT = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".svelte", ".astro"]);
const METHOD = /^\s+(?:(?:async|static|get|set|private|public|protected|override|readonly)\s+|\*\s*)*(#?[\p{L}_$][\p{L}\p{N}_$]*)\s*(?:<[^>]*>)?\([^;]*\{\s*(?:[^{]*\}\s*)?$/u;
const NOT_A_METHOD = new Set(["if", "for", "while", "switch", "catch", "with", "function", "return", "await", "do", "super", "constructor"]);
const CLOSES = /^\s*(?:[})\]]|end\b|fi\b|done\b)/;
const CALLED = /(?<![\p{L}\p{N}_$])([\p{L}_$][\p{L}\p{N}_$]*[?!]?)\s*\(/gu;
const WORD = /[\w$\u0080-\uffff]+/g;
const LONGEST_LINE = 500;

const depthOf = (line: string): number => line.length - line.trimStart().length;

export function partsOf(file: string, text: string): Place[] {
  const known = definedIn(file, text), at = new Set(known.map((p) => p.line));
  if (!SCRIPT.has(extname(file).toLowerCase())) return known;
  const methods = text.split("\n").flatMap((l, i) => {
    const name = l.length <= LONGEST_LINE && !at.has(i + 1) ? METHOD.exec(l)?.[1] : undefined;
    return name && !NOT_A_METHOD.has(name) ? [{ file, line: i + 1, name, kind: "method" }] : [];
  });
  return [...known, ...methods].sort((a, b) => a.line - b.line);
}

const PLAIN_STRINGS = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`|\/\/.*/g;
const OPENS_WITHIN = 15;

export interface Shape { file: string; lines: readonly string[]; parts: readonly Place[]; closes: ReadonlyMap<number, number> }

export function shapeOf(file: string, text: string): Shape {
  const lines = text.split("\n"), parts = partsOf(file, text), closes = new Map<number, number>(), open: number[] = [];
  let line = 1, sound = true;
  for (const c of blanked(text).replace(PLAIN_STRINGS, (q) => q.replace(/[^\n]/g, ""))) {
    if (c === "\n") line++;
    else if (c === "{") open.push(line);
    else if (c === "}") { const from = open.pop(); if (from === undefined) sound = false; else closes.set(from, Math.max(line, closes.get(from) ?? 0)); }
  }
  if (!sound || open.length) closes.clear();
  return { file, lines, parts, closes };
}

export function endOf({ lines, closes }: Shape, line: number): number {
  const depth = depthOf(lines[line - 1] ?? "");
  let last = line;
  for (let n = line; n <= Math.min(lines.length, line + OPENS_WITHIN); n++) {
    const end = closes.get(n);
    if (end) return end;
    if (/;\s*$/.test(lines[n - 1]!) || (n > line && !lines[n - 1]!.trim())) break;
  }
  for (let n = line; n < lines.length; n++) {
    const l = lines[n]!;
    if (!l.trim()) continue;
    if (depthOf(l) <= depth) return CLOSES.test(l) ? n + 1 : last;
    last = n + 1;
  }
  return last;
}

export function around(shape: Shape, use: Place, used: string): Place | undefined {
  return shape.parts.findLast((p) => p.name !== used && !HOLDS_NOTHING.test(p.kind) && p.line <= use.line && endOf(shape, p.line) >= use.line && (p.line < use.line || /[{=:]/.test(shape.lines[p.line - 1]!)) && isBody(shape, p));
}

const HOLDS_NOTHING = /^(?:type|typealias|import|module|namespace)$/;
const isBody = ({ lines }: Shape, p: Place): boolean => !/^(?:let|var|val|const|static|value)$/.test(p.kind) || /=>|\bfunction\b|\bfunc\b|\blambda\b/.test(lines[p.line - 1]!);

export const calledIn = (shape: Shape, from: number): string[] => [...new Set([...shape.lines.slice(from - 1, endOf(shape, from)).filter((l) => l.length <= LONGEST_LINE).join("\n").matchAll(CALLED)].map((m) => m[1]!))];

const HOLDS_MEMBERS = /^(?:class|struct|interface|trait|protocol|object|module|enum|record|extension|mixin|actor|contract|impl)$/;
const IS_CALLED = /^(?:func|function\*?|fn|fun|def|defp|sub|proc|method|procedure|macro)$/;
const IMPL = /^\s*(?:unsafe\s+)?impl\b(?:\s*<[^{]*?>)?\s+(?:[^{]*?\bfor\s+)?([\p{L}_][\p{L}\p{N}_]*)/u;

export function outlineOf(file: string, text: string): Place[] {
  const lines = text.split("\n"), impls = extname(file).toLowerCase() === ".rs" ? lines.flatMap((l, i) => { const name = IMPL.exec(l)?.[1]; return name ? [{ file, line: i + 1, name, kind: "impl" }] : []; }) : [];
  const within: { depth: number; part: Place }[] = [], out: Place[] = [];
  for (const part of [...partsOf(file, text), ...impls].sort((a, b) => a.line - b.line)) {
    const depth = depthOf(lines[part.line - 1]!);
    while (within.length && within.at(-1)!.depth >= depth) within.pop();
    const holder = within.at(-1)?.part;
    if (part.kind !== "impl" && !holder) out.push(part);
    else if (holder && HOLDS_MEMBERS.test(holder.kind) && (IS_CALLED.test(part.kind) || HOLDS_MEMBERS.test(part.kind))) out.push(part);
    within.push({ depth, part });
  }
  return out;
}

export interface Mapped { file: string; lines: number; names: { name: string; line: number; relied: number }[] }

const A_TEST = /(?:^|[/\\._-])(?:tests?|spec|__tests__|testdata|fixtures?)(?:[/\\._-]|$)/i;
const NAME_LEAST = 3;
const SHARED_MOST = 2;

export const isTest = (file: string): boolean => A_TEST.test(file);

export async function mapOf(texts: ReadonlyMap<string, string>, near: (file: string) => boolean): Promise<Mapped[]> {
  const files = [...texts.keys()], defined = new Map<string, number>(), turn = turns(), held: { file: string; lines: number; names: Place[]; stem: string }[] = [], out: Mapped[] = [];
  for (const file of files) {
    await turn();
    const text = texts.get(file)!, lines = text.split("\n");
    const names = [...new Map(outlineOf(file, blanked(text)).map((p) => [p.name, p])).values()];
    for (const p of names) defined.set(p.name, (defined.get(p.name) ?? 0) + 1);
    held.push({ file, lines: lines.length - (lines.at(-1) === "" ? 1 : 0), names, stem: basename(file, extname(file)) });
  }
  const asked = new Set([...held.map((h) => h.stem), ...[...defined].filter(([name, n]) => n <= SHARED_MOST && name.length >= NAME_LEAST).map(([name]) => name)]), holders = new Map<string, number[]>();
  for (const [i, file] of files.entries()) { await turn(); for (const w of new Set(texts.get(file)!.match(WORD))) if (asked.has(w)) { const at = holders.get(w); if (at) at.push(i); else holders.set(w, [i]); } }
  for (const [i, { file, lines, names, stem }] of held.entries()) {
    await turn();
    const means = new Set(holders.get(stem)), folder = dirname(file), beside = near(file);
    const relied = (name: string): number => (defined.get(name)! > SHARED_MOST ? 0 : (holders.get(name) ?? []).filter((h) => h !== i && (means.has(h) || (beside && dirname(files[h]!) === folder))).length);
    out.push({ file, lines, names: names.map((p) => ({ name: p.name, relied: relied(p.name), line: p.line })).sort((a, b) => b.relied - a.relied || a.line - b.line) });
  }
  return out;
}
