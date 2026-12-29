export const COMMAND_PATIENCE_MS = 1000;

export class Arrivals {
  #any = new AbortController();
  #person = new AbortController();
  #overdue = new AbortController();

  get any(): AbortSignal { return this.#any.signal; }
  get person(): AbortSignal { return this.#person.signal; }
  get overdue(): AbortSignal { return this.#overdue.signal; }

  follow(waiting: readonly { person?: true }[]): void {
    const person = waiting.some((message) => message.person);
    if (waiting.length) this.#any.abort();
    else if (this.any.aborted) this.#any = new AbortController();
    if (person === this.person.aborted) return;
    if (!person) { this.#person = new AbortController(); this.#overdue = new AbortController(); return; }
    this.#person.abort();
    const overdue = this.#overdue;
    setTimeout(() => overdue.abort(), COMMAND_PATIENCE_MS).unref();
  }
}

export const FIRED = Symbol("fired");

export async function unlessFired<T>(work: Promise<T>, signal: AbortSignal): Promise<T | typeof FIRED> {
  let tell = (): void => {};
  const came = new Promise<typeof FIRED>((resolve) => { tell = () => resolve(FIRED); });
  if (signal.aborted) tell();
  else signal.addEventListener("abort", tell, { once: true });
  try { return await Promise.race([work, came]); } finally { signal.removeEventListener("abort", tell); }
}
