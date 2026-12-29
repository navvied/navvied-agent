import { isUtf8 } from "node:buffer";
import { readFileSync, statSync } from "node:fs";
import type { Repository } from "../repository.ts";
import { basename, join } from "node:path";
import { turns } from "../turns.ts";
import { listFiles } from "./file-list.ts";
import { shownText } from "./text-file.ts";

export interface Search { pattern: string; literal?: boolean; insensitive: boolean; glob?: string; type?: string; multiline: boolean; before: number; after: number; mode: "content" | "files_with_matches" | "count" }

export type Found = { lines: string[]; partial: boolean; tooLarge?: number } | string;
export interface Tried { found: Found; by: number }

const SEARCH_LIMIT = 20_000;
const MAX_FILE = 50_000_000;
const HEAD = 8_000;
const PLAIN_WORD = /^[\w \-/:,;"'=<>@#%&!~`]+$/;
const ASCII = /^[\u0001-\u007f]+$/;
const LOOKS_PAST_THE_LINE = /\(\?<?!/;
const TYPES: Record<string, string[]> = { ts: ["ts", "tsx", "mts", "cts"], js: ["js", "jsx", "mjs", "cjs"], py: ["py", "pyi"], rust: ["rs"], go: ["go"], java: ["java"], c: ["c", "h"], cpp: ["cpp", "cc", "cxx", "hpp", "hh", "h"], md: ["md", "markdown"], json: ["json"], yaml: ["yaml", "yml"], html: ["html", "htm"], css: ["css", "scss"], sh: ["sh", "bash"], rb: ["rb"], php: ["php"], swift: ["swift"], kotlin: ["kt", "kts"], sql: ["sql"], toml: ["toml"] };

const NOT_A_PATTERN = "Error: the pattern is not a valid regular expression.";

interface Ready { search: Search; regex: RegExp; one: RegExp; needle: Buffer | undefined; whole: boolean }

function ready(s: Search): Ready | undefined {
  try {
    const regex = new RegExp(s.literal ? s.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : s.pattern, `g${s.insensitive ? "i" : ""}m${s.multiline ? "s" : ""}`);
    return { search: s, regex, one: new RegExp(regex.source, regex.flags.replace("g", "")), needle: (s.literal ? ASCII : PLAIN_WORD).test(s.pattern) && !s.insensitive ? Buffer.from(s.pattern) : undefined, whole: !LOOKS_PAST_THE_LINE.test(regex.source) };
  } catch { return undefined; }
}

function hitsIn(text: string, lines: readonly string[], { search, regex, one }: Ready): Set<number> {
  const hit = new Set<number>();
  if (!search.multiline) { lines.forEach((l, n) => { if (one.test(l)) hit.add(n); }); return hit; }
  const starts: number[] = [];
  let at = 0;
  for (const l of lines) { starts.push(at); at += l.length + 1; }
  const lineAt = (i: number): number => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m]! <= i) lo = m; else hi = m - 1; } return lo; };
  for (const m of text.matchAll(regex)) for (let n = lineAt(m.index!); n <= lineAt(m.index! + Math.max(0, m[0].length - 1)); n++) hit.add(n);
  return hit;
}

function told(file: string, text: string, r: Ready, out: string[]): void {
  const lines = text.split("\n"), s = r.search;
  if (lines.at(-1) === "") lines.pop();
  const hit = hitsIn(text, lines, r);
  if (!hit.size) return;
  if (s.mode === "files_with_matches") { out.push(file); return; }
  if (s.mode === "count") { out.push(`${file}:${hit.size}`); return; }
  const shown = new Set<number>();
  for (const n of hit) for (let k = Math.max(0, n - s.before); k <= Math.min(lines.length - 1, n + s.after); k++) shown.add(k);
  let last = -2;
  for (const n of [...shown].sort((x, y) => x - y)) {
    if ((s.before || s.after) && out.length && n !== last + 1) out.push("--");
    out.push(`${file}${hit.has(n) ? ":" : "-"}${n + 1}${hit.has(n) ? ":" : "-"}${lines[n]!.replace(/\r$/, "").slice(0, 300)}`);
    last = n;
  }
}

export async function searchHere(root: string, dir: boolean, tries: readonly Search[], signal: AbortSignal, repository?: Repository): Promise<Tried> {
  const s = tries[0]!, ways = tries.map(ready), usable = ways.flatMap((w, by) => (w ? [{ ...w, by, out: [] as string[] }] : []));
  if (!usable.length) return { found: NOT_A_PATTERN, by: 0 };
  if (s.type && !TYPES[s.type]) return { found: `Error: unknown file type "${s.type}". Known: ${Object.keys(TYPES).join(", ")}.`, by: 0 };
  const only = s.glob ? new Bun.Glob(s.glob) : undefined, exts = s.type ? TYPES[s.type]! : undefined;
  const listing = dir ? await listFiles(root, { hidden: true, signal, repository }) : { files: [basename(root)], partial: false };
  const base = dir ? root : join(root, "..");
  let partial = listing.partial, left = usable, tooLarge = 0;
  const turn = turns();
  for (const file of [...listing.files].sort()) {
    if (only && !only.match(s.glob!.includes("/") ? file : basename(file))) continue;
    if (exts && !exts.includes(file.slice(file.lastIndexOf(".") + 1).toLowerCase())) continue;
    await turn();
    if (signal.aborted) { partial = true; break; }
    let bytes: Buffer, text: string | undefined;
    try { if (statSync(join(base, file)).size > MAX_FILE) { tooLarge++; continue; } bytes = readFileSync(join(base, file)); } catch { continue; }
    const wide = bytes.subarray(0, HEAD).includes(0);
    for (const [i, way] of left.entries()) {
      if (way.needle && !wide && !bytes.includes(way.needle)) continue;
      text ??= wide || !isUtf8(bytes) ? shownText(bytes) : bytes.toString("utf8");
      if (text === undefined) break;
      if (way.whole && !way.one.test(text)) continue;
      const before = way.out.length;
      told(file, text, way, way.out);
      if (way.out.length > before) { left = left.slice(0, i + 1); break; }
    }
    if (left[0]!.out.length >= SEARCH_LIMIT) { partial = true; break; }
  }
  if (!ways[0] && !usable.some((w) => w.out.length)) return { found: NOT_A_PATTERN, by: 0 };
  const best = usable.find((w) => w.out.length) ?? usable[0]!;
  return { found: { lines: best.out, partial, ...(tooLarge ? { tooLarge } : {}) }, by: best.by };
}
