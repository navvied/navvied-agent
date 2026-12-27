import { TOOL_NOTICES } from "./memory-words.ts";

const FENCE = /^\s*(?:```|~~~)/;
const CODE_INDENT = /^(?: {4}|\t)/;
const NOT_PROSE_START = /^\s*(?:>|\/\/|#|\*|\$|[{}[\]<|])/;
const PROMPT = /^\s*(?:PS [A-Za-z]:\\[^>]*>|[A-Za-z]:\\[^>]*>|[\w.-]+@[\w.-]+:\S*\s*[$#%]|>>>|❯|➜)/;
const LOG_LINE = new RegExp([
  String.raw`\b\d{1,2}:\d{2}:\d{2}\b`,
  String.raw`\b\d{4}-\d{2}-\d{2}[T ]\d{2}`,
  String.raw`\b(?:ERROR|WARN|WARNING|INFO|DEBUG|TRACE|FATAL|CRITICAL|PANIC)\b`,
  String.raw`^\s*at\s+\S.*[:(]\d+`,
  String.raw`File "[^"]+", line \d+`,
  String.raw`Traceback \(most recent call last\)`,
  String.raw`(?:^|\s)(?:[\w.-]*\/)+[\w.-]+\.\w+:\d+`,
  String.raw`\b[\w-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|c|cc|cpp|h|rb|php|cs|kt|swift):\d+`,
].join("|"));
const TYPED_LINE_MAX = 5_000;
const LEADING_TYPED = 2;
const SCAN_HALF = 32_000;
const TYPED_LOOKING_LINE = 160;
const COMPILER_LINE = /^\s*(?:(?:warning|error)(?:\[\w+\])?:|-->\s|\d*\s*\||=\s*note:)/;
const NOTE_LINE = /^\s*note:/i;
const MANY_LINES = 6;
const PASTED_BLOCK = 3;
const QUOTE_SPAN_MAX = 400;
const QUOTED = new RegExp(`"[^"]{0,${QUOTE_SPAN_MAX}}"|“[^”]{0,${QUOTE_SPAN_MAX}}”|«[^»]{0,${QUOTE_SPAN_MAX}}»|„[^“”]{0,${QUOTE_SPAN_MAX}}[“”]|「[^」]{0,${QUOTE_SPAN_MAX}}」|『[^』]{0,${QUOTE_SPAN_MAX}}』`, "g");
export const QUOTE_MARK = "\u0000";

const isToolNotice = (line: string): boolean => { const lower = line.trimStart().toLowerCase(); return TOOL_NOTICES.some((opening) => lower.startsWith(opening)); };

const isProse = (line: string): boolean =>
  line.length <= TYPED_LINE_MAX && !CODE_INDENT.test(line) && !NOT_PROSE_START.test(line) && !PROMPT.test(line) && !LOG_LINE.test(line) && !isToolNotice(line);

const withoutSpeech = (text: string): string =>
  text.replace(QUOTED, (span) => (/\s/.test(span.slice(1, -1)) ? span.replace(/[^\n]+/g, QUOTE_MARK) : span));

function blocksOf(lines: readonly string[]): number[] {
  const sizes = new Array<number>(lines.length).fill(0);
  for (let i = 0; i < lines.length;) {
    let end = i;
    while (end < lines.length && lines[end]!.trim()) end++;
    for (let k = i; k < end; k++) sizes[k] = end - i;
    i = Math.max(end, i + 1);
  }
  return sizes;
}

function scanned(message: string): string {
  if (message.length <= SCAN_HALF * 2) return message;
  const head = message.slice(0, SCAN_HALF), tail = message.slice(-SCAN_HALF);
  return `${head.slice(0, Math.max(head.lastIndexOf("\n"), 0))}\n\n${tail.slice(tail.indexOf("\n") + 1)}`;
}

function withoutCompilerNotes(lines: readonly string[], prose: boolean[]): boolean[] {
  const sizes = blocksOf(lines);
  return prose.map((typed, i) => {
    if (!typed || !NOTE_LINE.test(lines[i]!)) return typed;
    let start = i;
    while (start > 0 && lines[start - 1]!.trim()) start--;
    return !lines.slice(start, start + (sizes[i] ?? 0)).some((line) => COMPILER_LINE.test(line));
  });
}

function typedMask(lines: readonly string[]): boolean[] {
  let fenced = false;
  const prose = withoutCompilerNotes(lines, lines.map((line) => {
    const fence = FENCE.test(line);
    if (fence) fenced = !fenced;
    return !fence && !fenced && isProse(line);
  }));
  if (lines.length <= MANY_LINES) return prose;
  const filled = lines.map((line) => line.trim().length > 0);
  if (lines.every((_, i) => !filled[i] || prose[i])) {
    if (lines.every((line) => line.length <= TYPED_LOOKING_LINE)) return prose;
    const first = filled.indexOf(true), last = filled.lastIndexOf(true);
    return lines.map((_, i) => i === first || i === last);
  }
  const first = filled.indexOf(true);
  const sizes = blocksOf(lines);
  const firstBlockEnd = first + (sizes[first] ?? 0);
  const pasteBelowIsCode = lines.slice(first, firstBlockEnd).some((_, k) => !prose[first + k]);
  let leading = 0;
  while (pasteBelowIsCode && leading < LEADING_TYPED && prose[first + leading] && first + leading < firstBlockEnd) leading++;
  return lines.map((_, i) => prose[i]! && ((sizes[i] ?? 0) < PASTED_BLOCK || (i >= first && i < first + leading)));
}

export function typedLines(message: string): (string | undefined)[] {
  const lines = withoutSpeech(scanned(message)).split(/\r?\n/);
  const typed = typedMask(lines);
  const out: (string | undefined)[] = [];
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    if (typed[i]) out.push(line.trim());
    else if (out.at(-1) !== undefined || !out.length) out.push(undefined);
  });
  return out;
}
