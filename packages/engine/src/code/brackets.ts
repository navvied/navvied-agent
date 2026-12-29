import { extname } from "node:path";

export interface OpenEnd { line: number; what: string }

interface Family { line: string; block?: readonly [string, string]; quotes: readonly string[]; nested?: true; overLines?: true }

const SLASHED = { line: "//", block: ["/*", "*/"] as const };
const FAMILIES: Readonly<Record<string, Family>> = {
  ".java": { ...SLASHED, quotes: ['"""', '"'] }, ".c": { ...SLASHED, quotes: ['"'] }, ".h": { ...SLASHED, quotes: ['"'] },
  ".cc": { ...SLASHED, quotes: ['"'] }, ".cpp": { ...SLASHED, quotes: ['"'] }, ".cxx": { ...SLASHED, quotes: ['"'] }, ".hpp": { ...SLASHED, quotes: ['"'] }, ".hh": { ...SLASHED, quotes: ['"'] },
  ".cs": { ...SLASHED, quotes: ['"'] }, ".kt": { ...SLASHED, quotes: ['"""', '"'], nested: true }, ".kts": { ...SLASHED, quotes: ['"""', '"'], nested: true },
  ".scala": { ...SLASHED, quotes: ['"""', '"'], nested: true }, ".swift": { ...SLASHED, quotes: ['"""', '"'], nested: true }, ".dart": { ...SLASHED, quotes: ["'''", '"""', "'", '"'] },
  ".go": { ...SLASHED, quotes: ["`", '"'] }, ".rs": { ...SLASHED, quotes: ['"'], nested: true, overLines: true }, ".zig": { line: "//", quotes: ['"'] }, ".proto": { ...SLASHED, quotes: ['"', "'"] },
  ".py": { line: "#", quotes: ['"""', "'''", '"', "'"] },
  ".css": { line: "", block: ["/*", "*/"], quotes: ['"', "'"] }, ".tf": { ...SLASHED, quotes: ['"'] }, ".sol": { ...SLASHED, quotes: ['"', "'"] },
};
const CLOSES: Readonly<Record<string, string>> = { ")": "(", "]": "[", "}": "{" };
const OPENS = new Set(Object.values(CLOSES));
const BEYOND_THE_SCAN: Readonly<Record<string, RegExp>> = {
  ".py": /\b[a-zA-Z]?[fFtT][a-zA-Z]?["']/, ".cs": /\$"|@"|"""/, ".cc": /R"/, ".cpp": /R"/, ".cxx": /R"/, ".hpp": /R"/, ".hh": /R"/, ".rs": /\br#*"/, ".swift": /\\\(|#"/, ".dart": /\$\{|\br['"]/, ".kt": /\$\{/, ".kts": /\$\{/, ".scala": /\$\{/, ".tf": /\$\{|<</, ".zig": /\\\\/,
};
const CONDITIONAL = /^\s*#\s*(?:if|el)/m;
const ONE_LETTER = /'(?:\\(?:u\{?[0-9a-fA-F]+\}?|x[0-9a-fA-F]+|[0-7]+|.)|[^'\\\n])'/uy;

export const canScan = (file: string, text: string): boolean => {
  const kind = extname(file).toLowerCase();
  return kind in FAMILIES && !CONDITIONAL.test(text) && !BEYOND_THE_SCAN[kind]?.test(text);
};

function afterBlock(text: string, from: number, [opens, closes]: readonly [string, string], nested: boolean): number {
  let depth = 1, at = from + opens.length;
  while (depth) {
    const end = text.indexOf(closes, at), again = nested ? text.indexOf(opens, at) : -1;
    if (end < 0) return -1;
    if (again >= 0 && again < end) { depth++; at = again + opens.length; } else { depth--; at = end + closes.length; }
  }
  return at;
}

function afterQuote(text: string, from: number, quote: string, several: boolean): number {
  for (let at = from + quote.length; at < text.length; at++) {
    if (text[at] === "\\" && quote !== "`") { at++; continue; }
    if (text[at] === "\n" && !several) return -1;
    if (text.startsWith(quote, at)) return at + quote.length;
  }
  return -1;
}

export function leftOpen(file: string, text: string): OpenEnd | undefined {
  const family = FAMILIES[extname(file).toLowerCase()]!, open: { bracket: string; at: number }[] = [];
  const lineAt = (at: number): number => text.slice(0, at).split("\n").length;
  for (let at = 0; at < text.length;) {
    const letter = text[at]!;
    if (family.line && text.startsWith(family.line, at)) { const end = text.indexOf("\n", at); at = end < 0 ? text.length : end; continue; }
    if (family.block && text.startsWith(family.block[0], at)) {
      const next = afterBlock(text, at, family.block, family.nested === true);
      if (next < 0) return { line: lineAt(at), what: "a comment is opened and never closed" };
      at = next;
      continue;
    }
    const quote = family.quotes.find((q) => text.startsWith(q, at));
    if (quote) {
      const next = afterQuote(text, at, quote, quote.length > 1 || quote === "`" || family.overLines === true);
      if (next < 0) return { line: lineAt(at), what: "a text in quotes is opened and never closed" };
      at = next;
      continue;
    }
    ONE_LETTER.lastIndex = at;
    if (letter === "'" && ONE_LETTER.test(text)) { at = ONE_LETTER.lastIndex; continue; }
    if (OPENS.has(letter)) open.push({ bracket: letter, at });
    else if (CLOSES[letter]) {
      const last = open.pop();
      if (!last) return { line: lineAt(at), what: `a ${letter} closes nothing` };
      if (last.bracket !== CLOSES[letter]) return { line: lineAt(at), what: `a ${letter} stands where the ${last.bracket} of line ${lineAt(last.at)} should be closed` };
    }
    at++;
  }
  const last = open.at(-1);
  return last && { line: lineAt(last.at), what: `the ${last.bracket} is never closed` };
}
