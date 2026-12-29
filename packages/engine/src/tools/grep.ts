import { leftOutNote, privateBelow } from "./file-list.ts";
import { existsSync, statSync } from "node:fs";
import { basename, dirname } from "node:path";
import type { Tool } from "../types.ts";
import { searchHere, type Found, type Search, type Tried } from "./grep-js.ts";
import { symbolSearch } from "./symbols.ts";
import { clip, missing, num, place, run, str } from "./util.ts";

const MOST_MATCHES = 100;
const PER_FILE = 50;
const OUTPUT_LIMIT = 400_000;

interface Page { offset: number; limit: number | undefined; context: boolean; noun: string }

export function shortened(all: string[], partial: boolean, page: Page = { offset: 0, limit: undefined, context: false, noun: "matches" }): string {
  const lines = all.slice(page.offset);
  const where = (l: string): string => /^(.+?):\d+:/.exec(l)?.[1] ?? "";
  const files = new Set(lines.map(where));
  const most = page.limit ?? MOST_MATCHES;
  const perFile = page.limit !== undefined || page.context ? most : files.size === 1 ? MOST_MATCHES : PER_FILE;
  const seen = new Map<string, number>();
  const kept: string[] = [];
  const hidden = new Map<string, number>();
  for (const l of lines) {
    const f = where(l), n = (seen.get(f) ?? 0) + 1;
    seen.set(f, n);
    if (n <= perFile && kept.length < most) kept.push(l); else hidden.set(f, (hidden.get(f) ?? 0) + 1);
  }
  const more = [...hidden.values()].reduce((a, b) => a + b, 0);
  if (!more && !partial) return kept.join("\n");
  const inFiles = hidden.size > 1 && !page.context ? ` in ${hidden.size} files` : hidden.size === 1 && files.size > 1 && !page.context ? " in 1 file" : "";
  const next = page.offset + kept.length;
  return `${kept.join("\n")}\n[${partial ? "at least " : ""}${more} more ${page.noun}${inFiles} were not shown: narrow the pattern, add a glob, search one file, or continue with offset ${next}]`;
}

const COUNTED_FROM = 5;
const MODES = ["content", "files_with_matches", "count"] as const;
type Mode = (typeof MODES)[number];

const ALIASES: Record<string, string> = { "-i": "ignore_case", "-C": "context", "-A": "after", "-B": "before", head_limit: "limit", "-n": "" };

async function withRipgrep(root: string, directory: boolean, search: Search, page: Page, signal: AbortSignal): Promise<Found> {
  const base = directory ? root : dirname(root), target = directory ? "." : basename(root);
  const argv = ["rg", "--no-messages", "--color", "never", "--hidden", "-g", "!.git", "-g", "!node_modules", ...(directory ? privateBelow(root).flatMap((f) => ["-g", `!/${f}`]) : []), ...(search.mode === "files_with_matches" ? ["-l", "--sortr", "modified"] : search.mode === "count" ? ["-c", "-H", "--sort", "path"] : ["-nH", "--no-heading", "--sort", "path", "--max-columns", "300", ...(search.before ? ["-B", String(search.before)] : []), ...(search.after ? ["-A", String(search.after)] : [])]),
    ...(search.insensitive ? ["-i"] : []), ...(search.multiline ? ["-U", "--multiline-dotall"] : []), ...(search.glob ? ["-g", search.glob] : []), ...(search.type ? ["-t", search.type] : []), ...(search.literal ? ["-F"] : []), "-e", search.pattern, target];
  const r = await run(argv, { cwd: base, signal, timeoutMs: 30_000 });
  const text = r.output.trim();
  if (!text) return { lines: [], partial: false };
  const all = text.split("\n").map((l) => l.replace(/^\.[\\/]/, ""));
  const lines = (search.mode === "content" ? all.filter((l) => (page.context ? /^(.+?[:-]\d+[:-]|--$)/ : /^.+?:\d+:/).test(l)) : all.filter((l) => (search.mode === "count" ? /^.+:\d+$/ : /./).test(l) && !/^rg: /.test(l))).map((l) => (l.length > 300 ? `${l.slice(0, 300)}…` : l));
  if (!lines.length) return /^No matches/.test(text) ? { lines: [], partial: false } : `Error: ${text.slice(0, 300)}`;
  return { lines, partial: r.output.length >= OUTPUT_LIMIT };
}

const BEYOND_RIPGREP = /[^\u0000-\u007f]/;
const MISREAD = "\ufffd";

async function byRipgrep(root: string, directory: boolean, tries: readonly Search[], page: Page, signal: AbortSignal, here: () => Promise<Tried>): Promise<Tried> {
  let first: Found | undefined;
  for (const [by, s] of tries.entries()) {
    const found = await withRipgrep(root, directory, s, page, signal);
    first ??= found;
    if (typeof found === "string" || !found.lines.length) continue;
    if (!found.lines.some((l) => l.includes(MISREAD))) return { found, by };
    const own = await here();
    return typeof own.found === "string" ? { found, by } : own;
  }
  const own = BEYOND_RIPGREP.test(tries[0]!.pattern) ? await here() : undefined;
  return own && typeof own.found !== "string" ? own : { found: first!, by: 0 };
}

export const grep: Tool = {
  name: "Grep",
  path: { in: "path" },
  readOnly: true,
  description: "Search files (ripgrep regex). output_mode symbol: a name's uses; pattern . maps code. Count many files by script.",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string" },
      path: { type: "string" },
      glob: { type: "string" },
      ignore_case: { type: "boolean" },
      context: { type: "number" },
      output_mode: { type: "string" },
      limit: { type: "number" },
      offset: { type: "number" },
    },
    required: ["pattern"],
  },
  fixArgs: (a) => Object.fromEntries(Object.entries(a).flatMap(([k, v]) => (k in ALIASES ? (ALIASES[k] ? [[ALIASES[k]!, v]] : []) : [[k, v]]))),
  title: (a) => `Search: ${str(a.pattern)}`,
  async run(a, ctx) {
    const root = place(ctx, a.path ?? ".");
    const pattern = str(a.pattern).replace(/\\(["'])/g, "$1");
    const symbols = str(a.output_mode) === "symbol";
    if (!pattern && !symbols) return "Error: empty pattern.";
    const mode: Mode = (MODES as readonly string[]).includes(str(a.output_mode)) ? (str(a.output_mode) as Mode) : "content";
    const count = (v: unknown): number => Math.min(20, Math.max(0, Math.floor(num(v, 0))));
    const context = count(a.context);
    const search: Search = { pattern, insensitive: a.ignore_case === true, multiline: a.multiline === true, before: context || count(a.before), after: context || count(a.after), mode, ...(a.glob ? { glob: str(a.glob) } : {}), ...(a.type ? { type: str(a.type) } : {}) };
    const page: Page = { offset: Math.max(0, Math.floor(num(a.offset, 0))), limit: a.limit === undefined ? undefined : Math.max(1, Math.floor(num(a.limit, MOST_MATCHES))), context: search.before + search.after > 0, noun: mode === "content" ? (search.before + search.after ? "lines" : "matches") : "files" };
    if (!existsSync(root)) return missing(ctx, root, "Use Glob to find the right path.");
    const directory = statSync(root).isDirectory(), known = symbols ? await symbolSearch(pattern, root, ctx) : undefined;
    if (known) return known;
    if (!pattern) return "No code here to map.";

    const rg = Bun.which("rg", { PATH: process.env.PATH ?? "" }) !== null;
    const plainly = /[^\w\s]/.test(pattern), tries: readonly (readonly [Search, string])[] = [
      [search, ""],
      ...(plainly ? [[{ ...search, literal: true }, "searched as plain text: as a regular expression it finds nothing"] as const] : []),
      ...(search.insensitive ? [] : [[{ ...search, insensitive: true, literal: plainly }, "nothing is written exactly so; these differ in upper and lower case"] as const]),
    ];
    const here = (): Promise<Tried> => searchHere(root, directory, tries.map(([s]) => s), ctx.signal, ctx.repository);
    const { found, by } = rg ? await byRipgrep(root, directory, tries.map(([s]) => s), page, ctx.signal, here) : await here();
    const leftOut = directory ? leftOutNote(root) : "";
    let note = (tries[by]![1] && `\n[${tries[by]![1]}]`) + leftOut;
    if (typeof found === "string") return found;
    const { lines, partial } = found;
    if (!rg) {
      const told = ctx.keep?.("grep-without-ripgrep", () => ({ said: false, close() {} }));
      if (!told?.said) note += "\n[searched without ripgrep: patterns follow JavaScript's rules, which differ a little from ripgrep's]";
      if (told) told.said = true;
    }
    if (found.tooLarge) note += `\n[${found.tooLarge} file${found.tooLarge === 1 ? "" : "s"} over 50 MB not searched: use a shell command for ${found.tooLarge === 1 ? "it" : "them"}]`;
    if (!lines.length) return `No matches.${found.tooLarge ? note : leftOut}`;
    if (mode === "count") {
      const total = lines.reduce((n, l) => n + Number(/:(\d+)$/.exec(l)?.[1] ?? 0), 0);
      return clip(`${shortened(lines, partial, page)}\n[${total} matching lines in ${lines.length} files]${note}`);
    }
    const shown = shortened(lines, partial, page);
    const where = (l: string): string => /^(.+?):\d+:/.exec(l)?.[1] ?? "";
    const files = mode === "files_with_matches" ? lines.length : new Set(lines.map(where)).size;
    const counted = partial || page.context || page.offset > 0 || page.limit !== undefined || lines.length <= COUNTED_FROM || shown.includes("were not shown");
    const total = counted ? "" : mode === "files_with_matches" ? `\n[${files} files]` : `\n[${lines.length} matching lines in ${files} file${files === 1 ? "" : "s"}]`;
    return clip(shown + total + note);
  },
};
