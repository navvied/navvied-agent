import type { ToolCall } from "./types.ts";

export const REPEAT_WARN = 3;
export const REPEAT_CLOSED = 5;

export const repeatNote = `[You took the same step ${REPEAT_WARN} times with the same result. It is not working: try something different, or tell the person what blocks you.]`;
export const stepClosedNote = "[You keep taking the same step with the same result. That step is closed: do not take it again. Say in one line what you wanted from it, then get it another way, or answer with what you have.]";
export const textRepeatNote = (unit: string): string => `[You began repeating yourself: "${unit}". The repeat was cut off. Do not write it again. Go on with the next step: use a tool, or give your answer.]`;
export const callRepeatNote = (tool: string): string => `[The ${tool} call was stopped: you were writing the same lines into it over and over. It did not run. Write it again without the repeat, in smaller pieces if it is long.]`;
export const thoughtRepeatNote = "[You began thinking the same words over and over, so it was stopped. You have thought enough: use a tool now, or give your answer.]";

export const stepKey = (calls: readonly ToolCall[], outputs: readonly unknown[]): string =>
  JSON.stringify(calls.map((call, i) => [call.name, call.arguments, outputs[i]]));

export class RepeatWatch {
  readonly #seen = new Map<string, number>();

  reset(): void {
    this.#seen.clear();
  }

  see(step: string): number {
    const times = (this.#seen.get(step) ?? 0) + 1;
    this.#seen.set(step, times);
    return times;
  }
}

const SENTENCE_REPEATS = 10;
const PARAGRAPH_REPEATS = 4;
const SENTENCE_MOST = 250;
const PERIOD_MOST = 1_500;
const PROSE_LEAST = 600;
const MARKS_LEAST = 2_000;
const CODE_OR_NUMBERED_LEAST = 4_000;
const LONGEST_LEAST = 4_000;
const KEPT = PERIOD_MOST * PARAGRAPH_REPEATS;
const UNIT_SHOWN = 80;
const FENCE = "```";
const MARKS_OR_TABLE = /^[^\p{L}]*$|\|/u;
const SENTENCE = /(?:\p{L}+[^\p{L}\n]+){3}/u;

const repeatIn = (tail: string, leastFor: (unit: string) => number): { period: number; span: number } | undefined => {
  const n = tail.length;
  for (let period = 1; period <= PERIOD_MOST; period++) {
    let same = 0;
    while (same < n - period && tail.charCodeAt(n - 1 - same) === tail.charCodeAt(n - 1 - same - period)) same++;
    const span = same + period;
    const long = period > SENTENCE_MOST;
    if (span < (long ? LONGEST_LEAST : PROSE_LEAST) || span < period * (long ? PARAGRAPH_REPEATS : SENTENCE_REPEATS)) continue;
    return span >= leastFor(tail.slice(n - period)) ? { period, span } : undefined;
  }
  return undefined;
};

const withoutNumbers = (text: string): string => text.replace(/\d+/g, "0");
const joined = (tail: string, text: string): string => (tail.endsWith("0") && text.startsWith("0") ? tail + text.slice(1) : tail + text);

const rawLengthOf = (raw: string, numbered: number): number => {
  let at = raw.length, left = numbered;
  while (at > 0 && left > 0) {
    if (/\d/.test(raw[at - 1]!)) while (at > 0 && /\d/.test(raw[at - 1]!)) at--; else at--;
    left--;
  }
  return raw.length - at;
};

export class TextRepeatWatch {
  #tail = "";
  #numberless = "";
  #fencePart = "";
  #loop: { period: number; span: number; numbered: boolean } | undefined;

  #inCode: boolean;

  constructor(asCode = false) { this.#inCode = asCode; }

  get found(): boolean { return this.#loop !== undefined; }

  see(text: string): boolean {
    const looked = this.#fencePart + text, fences = looked.split(FENCE);
    this.#fencePart = fences.at(-1)!.match(/`{0,2}$/)![0];
    let rest = text;
    if (fences.length > 1) {
      if (fences.length % 2 === 0) this.#inCode = !this.#inCode;
      this.#tail = this.#numberless = "";
      rest = fences.at(-1)!;
    }
    this.#tail = (this.#tail + rest).slice(-KEPT);
    const exact = repeatIn(this.#tail, (unit) => (this.#inCode ? CODE_OR_NUMBERED_LEAST : MARKS_OR_TABLE.test(unit) ? MARKS_LEAST : PROSE_LEAST));
    if (exact) { this.#loop = { ...exact, numbered: false }; return true; }
    if (this.#inCode) return false;
    this.#numberless = joined(this.#numberless, withoutNumbers(rest)).slice(-KEPT);
    const numbered = repeatIn(this.#numberless, (unit) => (SENTENCE.test(unit) && !MARKS_OR_TABLE.test(unit) ? CODE_OR_NUMBERED_LEAST : Infinity));
    if (numbered) this.#loop = { ...numbered, numbered: true };
    return numbered !== undefined;
  }

  kept(received: string): string {
    if (!this.#loop) return received;
    const { period, span, numbered } = this.#loop, dropped = numbered ? rawLengthOf(received, span - period) : span - period;
    return received.slice(0, received.length - dropped).trimEnd();
  }

  unit(received: string): string { return this.kept(received).slice(-(this.#loop?.period ?? 0)).trim().replace(/\s+/g, " ").slice(0, UNIT_SHOWN); }
}
