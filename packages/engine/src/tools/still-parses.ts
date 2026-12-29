import { basename, extname } from "node:path";

const MOST_CHARS = 2_000_000;
type Parse = (text: string) => void;

const script = (loader: "ts" | "tsx" | "js" | "jsx"): Parse => (text) => { new Bun.Transpiler({ loader }).transformSync(text); };
const INLINE_SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const NOT_A_SCRIPT = /\bsrc\s*=|\btype\s*=\s*["']?(?!module\b|text\/javascript\b|application\/javascript\b)[\w/+-]+/i;

function scriptsOfPage(text: string): void {
  for (const found of text.matchAll(INLINE_SCRIPT)) {
    if (NOT_A_SCRIPT.test(found[1]!)) continue;
    const start = found.index + found[0].indexOf(">") + 1;
    script("js")("\n".repeat(text.slice(0, start).split("\n").length - 1) + found[2]!);
  }
}

const PARSERS: Readonly<Record<string, Parse>> = {
  ".ts": script("ts"), ".mts": script("ts"), ".cts": script("ts"), ".tsx": script("tsx"),
  ".js": script("jsx"), ".mjs": script("jsx"), ".cjs": script("jsx"), ".jsx": script("jsx"),
  ".json": (text) => { if (text.trim()) Bun.JSONC.parse(text); }, ".jsonc": (text) => { if (text.trim()) Bun.JSONC.parse(text); },
  ".html": scriptsOfPage, ".htm": scriptsOfPage,
  ".toml": (text) => { Bun.TOML.parse(text); }, ".yaml": (text) => { Bun.YAML.parse(text); }, ".yml": (text) => { Bun.YAML.parse(text); },
};

interface Fault { message: string; line?: number }

const faultOf = (error: unknown): Fault => {
  const first = (error as { errors?: unknown[] }).errors?.[0] ?? error, at = (first as { position?: { line?: number } | null }).position?.line;
  return { message: String((first as { message?: unknown }).message ?? first).split("\n")[0]!, ...(at ? { line: at } : {}) };
};

const faultIn = (parse: Parse, text: string): Fault | undefined => { try { parse(text); return undefined; } catch (error) { return faultOf(error); } };

export interface Syntax { broke: boolean; said: string }
const NOTHING_TO_SAY: Syntax = { broke: false, said: "" };

export function syntaxOf(path: string, before: string | undefined, after: string): Syntax {
  const parse = PARSERS[extname(path).toLowerCase()];
  if (!parse || !after.trim() || after.length > MOST_CHARS || /\{\{|<%/.test(after)) return NOTHING_TO_SAY;
  const fault = faultIn(parse, after);
  if (!fault) return { broke: false, said: parse === scriptsOfPage && !/<script\b/i.test(after) ? "" : "\nSyntax checked: fine." };
  if (before !== undefined && faultIn(parse, before)) return NOTHING_TO_SAY;
  return { broke: true, said: `\nWarning: ${basename(path)} can no longer be read as ${extname(path).slice(1).toUpperCase()}${fault.line ? `, line ${fault.line}` : ""}: ${fault.message}. ${before === undefined ? "" : "It could before this change. "}Fix it now.` };
}
