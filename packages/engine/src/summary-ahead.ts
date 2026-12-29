import { cutFor } from "./context.ts";
import type { Message, SummaryReady } from "./types.ts";

export const AHEAD_AT = 0.7;
export const AHEAD_PAUSE_MS = 2_000;

interface Making { covered: Message[]; stop: AbortController; text: Promise<string | undefined>; ready?: string; finished: boolean }

export class SummaryAhead {
  #making: Making | undefined;
  #tried: Message | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly on: { make(messages: Message[], signal: AbortSignal): Promise<string>; ready(): void; failed(error: unknown): void }, private readonly pauseMs = AHEAD_PAUSE_MS) {}

  start(messages: readonly Message[]): void {
    if (this.#making && this.#covers(messages)) return;
    this.giveUp();
    const cut = cutFor(messages), newest = cut === undefined ? undefined : messages[cut - 1];
    if (!newest || newest === this.#tried) return;
    this.#tried = newest;
    const covered = messages.slice(0, cut), stop = new AbortController();
    const making: Making = { covered, stop, finished: false, text: this.on.make(covered, stop.signal)
      .catch((error: unknown) => { if (!stop.signal.aborted) this.on.failed(error); return undefined; })
      .then((text) => { making.finished = true; if (text && !stop.signal.aborted) { making.ready = text; this.on.ready(); } return making.ready; }) };
    this.#making = making;
  }

  startWhenIdle(messages: () => readonly Message[]): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.start(messages()), this.pauseMs);
    this.#timer.unref?.();
  }

  turnBegins(oneAtATime: boolean): void {
    clearTimeout(this.#timer);
    if (oneAtATime && this.#making?.finished === false) this.giveUp();
  }

  restore(messages: readonly Message[], kept: SummaryReady | undefined): void {
    this.giveUp();
    if (!kept || kept.covers >= messages.length) return;
    this.#making = { covered: messages.slice(0, kept.covers), stop: new AbortController(), text: Promise.resolve(kept.text), ready: kept.text, finished: true };
  }

  kept(messages: readonly Message[]): SummaryReady | undefined {
    return this.#making?.ready && this.#covers(messages) ? { text: this.#making.ready, covers: this.#making.covered.length } : undefined;
  }

  giveUp(): void {
    clearTimeout(this.#timer);
    this.#making?.stop.abort();
    this.#making = undefined;
  }

  async take(messages: readonly Message[], signal: AbortSignal): Promise<{ text: string; covers: number } | undefined> {
    const making = this.#making;
    if (!making) return undefined;
    if (!this.#covers(messages)) { this.giveUp(); return undefined; }
    const left = (): void => making.stop.abort();
    signal.addEventListener("abort", left, { once: true });
    const text = await making.text.finally(() => signal.removeEventListener("abort", left));
    this.#making = undefined;
    return text ? { text, covers: making.covered.length } : undefined;
  }

  #covers(messages: readonly Message[]): boolean { return this.#making!.covered.every((m, i) => messages[i] === m); }
}
