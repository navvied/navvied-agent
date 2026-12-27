const DENSE_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

export const fold = (text: string): string => text.normalize("NFD").replace(/(?<=[\p{Script=Latin}\p{Script=Greek}])\p{M}+/gu, "").normalize("NFC").toLowerCase();

export const wordsOf = (text: string): string[] => fold(text).match(/[\p{L}\p{N}]+/gu) ?? [];

export const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const isDense = (text: string): boolean => DENSE_RUN.test(text);

export function terms(text: string): string[] {
  return wordsOf(text).flatMap((w) => {
    if (!isDense(w)) return [w];
    const chars = [...w];
    return chars.length < 2 ? [w] : chars.slice(1).map((c, i) => chars[i]! + c);
  });
}

export function distance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let before: number[] = [];
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, before[j - 2]! + 1);
      next.push(best);
    }
    before = row;
    row = next;
  }
  return row[b.length]!;
}

export const slips = (word: string): number => (/\p{N}/u.test(word) ? 0 : word.length >= 9 ? 2 : word.length >= 5 ? 1 : 0);

export function closest(word: string, vocabulary: Iterable<string>): string | undefined {
  const limit = slips(word);
  if (!limit) return undefined;
  let best: string | undefined, at = limit + 1;
  for (const v of vocabulary) {
    const d = distance(word, v, Math.min(limit, at - 1));
    if (d < at && d > 0) { best = v; at = d; if (d === 1) break; }
  }
  return best;
}

const SHORTEST_PREFIX = 4;
const SHORTEST_SLIPPED = 5;

export function alike(asked: string, word: string): boolean {
  if (asked === word) return true;
  if (asked.length >= SHORTEST_PREFIX && word.length >= SHORTEST_PREFIX && (word.startsWith(asked) || asked.startsWith(word))) return true;
  return asked.length >= SHORTEST_SLIPPED && distance(asked, word, slips(asked)) <= slips(asked);
}

export class WordIndex {
  private readonly sorted: string[];
  private readonly known: ReadonlySet<string>;
  private readonly byLength = new Map<number, string[]>();

  constructor(words: Iterable<string>) {
    this.known = new Set(words);
    this.sorted = [...this.known].sort();
    for (const word of this.sorted) this.lengthOf(word.length).push(word);
  }

  alikeTo(asked: string): string[] {
    const found = new Set<string>();
    if (this.known.has(asked)) found.add(asked);
    if (asked.length >= SHORTEST_PREFIX) this.addPrefixed(asked, found);
    if (asked.length >= SHORTEST_SLIPPED) this.addSlipped(asked, found);
    return [...found];
  }

  private addPrefixed(asked: string, found: Set<string>): void {
    for (let at = this.firstFrom(asked); at < this.sorted.length && this.sorted[at]!.startsWith(asked); at++) found.add(this.sorted[at]!);
    for (let end = SHORTEST_PREFIX; end < asked.length; end++) if (this.known.has(asked.slice(0, end))) found.add(asked.slice(0, end));
  }

  private addSlipped(asked: string, found: Set<string>): void {
    const limit = slips(asked);
    for (let length = asked.length - limit; limit && length <= asked.length + limit; length++) {
      for (const word of this.byLength.get(length) ?? []) if (distance(asked, word, limit) <= limit) found.add(word);
    }
  }

  private lengthOf(length: number): string[] {
    const words = this.byLength.get(length) ?? [];
    this.byLength.set(length, words);
    return words;
  }

  private firstFrom(asked: string): number {
    let low = 0, high = this.sorted.length;
    while (low < high) { const mid = (low + high) >> 1; if (this.sorted[mid]! < asked) low = mid + 1; else high = mid; }
    return low;
  }
}
