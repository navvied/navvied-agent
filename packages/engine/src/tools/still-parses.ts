import { basename, extname } from "node:path";

const MOST_CHARS = 2_000_000;
type Parse = (text: string) => void;

const script = (loader: "ts" | "tsx" | "js" | "jsx"): Parse => (text) => { new Bun.Transpiler({ loader }).transformSync(text); };
const PARSERS: Readonly<Record<string, Parse>> = {
  ".ts": script("ts"), ".mts": script("ts"), ".cts": script("ts"), ".tsx": script("tsx"),
  ".js": script("jsx"), ".mjs": script("jsx"), ".cjs": script("jsx"), ".jsx": script("jsx"),
  ".json": (text) => { if (text.trim()) Bun.JSONC.parse(text); }, ".jsonc": (text) => { if (text.trim()) Bun.JSONC.parse(text); },
  ".toml": (text) => { Bun.TOML.parse(text); }, ".yaml": (text) => { Bun.YAML.parse(text); }, ".yml": (text) => { Bun.YAML.parse(text); },
};

interface Fault { message: string; line?: number }

const faultOf = (error: unknown): Fault => {
  const first = (error as { errors?: unknown[] }).errors?.[0] ?? error, at = (first as { position?: { line?: number } | null }).position?.line;
  return { message: String((first as { message?: unknown }).message ?? first).split("\n")[0]!, ...(at ? { line: at } : {}) };
};

const faultIn = (parse: Parse, text: string): Fault | undefined => { try { parse(text); return undefined; } catch (error) { return faultOf(error); } };

export function brokeIt(path: string, before: string | undefined, after: string): string {
  const parse = PARSERS[extname(path).toLowerCase()];
  if (!parse || after.length > MOST_CHARS || /\{\{|<%/.test(after)) return "";
  const fault = faultIn(parse, after);
  if (!fault || (before !== undefined && faultIn(parse, before))) return "";
  return `\nWarning: ${basename(path)} can no longer be read as ${extname(path).slice(1).toUpperCase()}${fault.line ? `, line ${fault.line}` : ""}: ${fault.message}. ${before === undefined ? "" : "It could before this change. "}Fix it now.`;
}
