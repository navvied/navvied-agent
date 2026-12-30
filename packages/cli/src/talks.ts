interface Words { numbers: string; words: ReadonlySet<string> }
interface Said { by: string; words: Words }

const KEPT = 60;
const SAID_BEFORE = 2;
const NEARLY_THE_SAME = 0.8;

const WORD = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]|[\p{L}\p{M}]+|\p{N}+/gu;

const wordsOf = (text: string): Words => {
  const all = text.toLowerCase().normalize("NFKC").match(WORD) ?? [];
  const isNumber = (word: string): boolean => /^\p{N}/u.test(word);
  return { numbers: all.filter(isNumber).join(" "), words: new Set(all.filter((word) => !isNumber(word))) };
};

const alike = (a: Words, b: Words): boolean => {
  if (a.numbers !== b.numbers) return false;
  const shared = [...a.words].filter((word) => b.words.has(word)).length, all = a.words.size + b.words.size - shared;
  return all === 0 || shared / all >= NEARLY_THE_SAME;
};

const pairOf = (a: string, b: string): string => [a, b].sort().join("|");

export class Talks {
  readonly #said = new Map<string, Said[]>();

  goesInCircles(from: string, to: string, text: string): boolean {
    const said = this.#said.get(pairOf(from, to)) ?? [], other = said.findLast((line) => line.by === to);
    if (!other) return false;
    const times = (by: string, words: Words): number => said.filter((line) => line !== other && line.by === by && alike(line.words, words)).length;
    return times(from, wordsOf(text)) >= SAID_BEFORE && times(to, other.words) >= SAID_BEFORE;
  }

  say(from: string, to: string, text: string): void {
    const pair = pairOf(from, to);
    this.#said.set(pair, [...(this.#said.get(pair) ?? []), { by: from, words: wordsOf(text) }].slice(-KEPT));
  }

  personWrote(to: string): void { for (const pair of [...this.#said.keys()]) if (pair.split("|").includes(to)) this.#said.delete(pair); }
}
