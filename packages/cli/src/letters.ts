import type { Away, AwayMessage, AwaySaid } from "./agent-desk.ts";

export interface Letter { computer: string; agent: string; name: string; by?: string; at: number; message: AwayMessage }
export const LETTER_KEPT_MS = 24 * 60 * 60_000;
export type Pause = (ms: number, stop: AbortSignal) => Promise<void>;

export const pauseFor: Pause = (ms, stop) => new Promise((done) => {
  if (stop.aborted) { done(); return; }
  const timer = setTimeout(done, ms);
  timer.unref?.();
  stop.addEventListener("abort", () => { clearTimeout(timer); done(); }, { once: true });
});
export const lostOnTheWay = (said: AwaySaid): boolean => said.delivery === "unknown";

export interface LetterParts {
  away: Pick<Away, "message">;
  now(): number;
  retryMs: readonly number[];
  pause: Pause;
  closing: AbortSignal;
  changed(): void;
  lost(letter: Letter): void;
  undelivered(letter: Letter, why: string | undefined): void;
}

const laneOf = (l: Letter): string => `${l.computer}:${l.agent}`;

export class Letters {
  #list: Letter[];
  readonly #askers = new Map<Letter, (said: AwaySaid) => void>();
  readonly #lanes = new Map<string, { computer: string; again: AbortController }>();

  constructor(private readonly p: LetterParts, kept: readonly Letter[] = []) { this.#list = [...kept]; }

  all(): readonly Letter[] { return this.#list; }

  computers(): string[] { return [...new Set(this.#list.map((l) => l.computer))]; }

  waits(by: string, computer: string, agent: string, text: string): boolean {
    return this.#list.some((l) => l.by === by && l.computer === computer && l.agent === agent && l.message.text === text && !l.message.reply);
  }

  send(letter: Letter): Promise<AwaySaid> {
    return new Promise((said) => {
      this.#askers.set(letter, said);
      this.#list.push(letter);
      this.p.changed();
      this.#go(letter);
    });
  }

  answered(thread: string, computer: string, agent: string): void {
    const done = this.#list.filter((l) => l.message.thread === thread && l.computer === computer && l.agent === agent && !l.message.reply);
    if (done.length) this.#drop(...done);
  }

  start(): void { for (const l of [...this.#list]) this.#go(l); }

  reached(computer: string): void { for (const lane of this.#lanes.values()) if (lane.computer === computer) lane.again.abort(); }

  #go(letter: Letter): void {
    const key = laneOf(letter), lane = this.#lanes.get(key);
    if (lane) { lane.again.abort(); return; }
    this.#lanes.set(key, { computer: letter.computer, again: new AbortController() });
    void this.#run(key);
  }

  async #run(key: string): Promise<void> {
    const lane = this.#lanes.get(key)!;
    try { await this.#deliver(key, lane); } finally { this.#lanes.delete(key); }
    const late = this.p.closing.aborted ? undefined : this.#next(key);
    if (late) this.#go(late);
  }

  async #deliver(key: string, lane: { again: AbortController }): Promise<void> {
    for (let tries = 0, letter = this.#next(key); letter && !this.p.closing.aborted; letter = this.#next(key)) {
      const left = letter.at + LETTER_KEPT_MS - this.p.now();
      if (left <= 0) { this.#drop(letter); this.p.undelivered(letter, undefined); continue; }
      lane.again = new AbortController();
      const said = await this.p.away.message(letter.computer, letter.message).catch((): AwaySaid => ({ ok: false, msg: "", delivery: "unknown" }));
      if (!lostOnTheWay(said)) {
        tries = 0;
        if (!this.#drop(letter)) continue;
        if (!this.#tell(letter, said) && !said.ok) this.p.undelivered(letter, said.msg);
        continue;
      }
      this.p.lost(letter);
      for (const l of this.#list) if (laneOf(l) === key) this.#tell(l, said);
      const wait = this.p.retryMs[tries++], stop = AbortSignal.any([this.p.closing, lane.again.signal]);
      await (wait === undefined ? pauseFor(left, stop) : this.p.pause(Math.min(wait, left), stop));
      if (lane.again.signal.aborted) tries = 0;
    }
  }

  #next(key: string): Letter | undefined { return this.#list.find((l) => laneOf(l) === key); }

  #tell(letter: Letter, said: AwaySaid): boolean {
    const asker = this.#askers.get(letter);
    this.#askers.delete(letter);
    asker?.(said);
    return asker !== undefined;
  }

  #drop(...letters: Letter[]): boolean {
    const before = this.#list.length;
    this.#list = this.#list.filter((l) => !letters.includes(l));
    if (this.#list.length === before) return false;
    this.p.changed();
    return true;
  }
}
