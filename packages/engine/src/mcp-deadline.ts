export const UNTIL_STOPPED = Number.POSITIVE_INFINITY;

export class Deadline {
  readonly #stop = new AbortController();
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(readonly ms: number) { this.resume(); }

  get signal(): AbortSignal { return this.#stop.signal; }
  get expired(): boolean { return this.#stop.signal.aborted; }

  pause(): void { clearTimeout(this.#timer); }
  resume(): void { this.pause(); if (!this.expired && Number.isFinite(this.ms)) this.#timer = setTimeout(() => this.#stop.abort(), this.ms); }
  end(): void { this.pause(); }
}
