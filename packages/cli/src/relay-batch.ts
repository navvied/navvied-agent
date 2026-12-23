import { REAL_TIMER, type Timer } from "./timer.ts";

export const BATCH_MS = 16;
export const BATCH_CHARS = 256 * 1024;

export class Batch {
  #lines: string[] = [];
  #chars = 0;
  #tick: unknown;
  #sent = Promise.withResolvers<void>();

  constructor(private readonly flush: (text: string) => Promise<void>, private readonly timer: Timer = REAL_TIMER) {}

  add(line: string): Promise<void> {
    const sent = this.#sent.promise;
    this.#lines.push(line);
    this.#chars += line.length;
    if (this.#chars >= BATCH_CHARS) this.#send();
    else this.#tick ??= this.timer.set(() => this.#send(), BATCH_MS);
    return sent;
  }

  drop(): void {
    this.#take().resolve();
  }

  #send(): void {
    const text = this.#lines.join("\n");
    const sent = this.#take();
    void this.flush(text).finally(sent.resolve);
  }

  #take(): ReturnType<typeof Promise.withResolvers<void>> {
    if (this.#tick !== undefined) this.timer.clear(this.#tick);
    this.#tick = undefined;
    this.#lines = [];
    this.#chars = 0;
    const taken = this.#sent;
    this.#sent = Promise.withResolvers<void>();
    return taken;
  }
}
