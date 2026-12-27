import { connectionDropped } from "./net.ts";
import { EmptyAnswer, ProviderError } from "./provider-error.ts";
import type { CallHandlers, ModelReply, ModelRequest, Provider, RetryInfo, StreamHandlers, TryBudget } from "../types.ts";

export const MAX_ATTEMPTS = 8;
export const MOST_WAIT_MS = 120_000;
export const EMPTY_STREAM_RETRIES = 2;
export const EMPTY_CALL_RETRIES = 1;
const FIRST_WAIT_MS = 1_000;
const LONGEST_WAIT_MS = 30_000;

export type Billing = "metered" | "capped" | "free";

export function retryable(e: unknown): boolean {
  if (e instanceof ProviderError) return !e.spent && (e.status === 408 || e.status === 429 || (e.status !== undefined && e.status >= 500));
  return connectionDropped(e);
}

export function reasonOf(e: unknown): string {
  if (e instanceof EmptyAnswer) return "the model sent back nothing";
  const status = e instanceof ProviderError ? e.status : undefined;
  if (status === 429) return "the model asked to slow down";
  if (status === 529 || status === 503) return "the model is busy";
  if (status === 408) return "the model took too long to answer";
  if (status !== undefined && status >= 500) return "the model's server had a problem";
  return "the connection to the model dropped";
}

export interface RetryOptions {
  attempts?: number;
  billing?: Billing | (() => Billing);
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  random?: () => number;
}

export interface Tries extends RetryOptions {
  signal: AbortSignal;
  worth: (e: unknown) => boolean;
  told?: (e: unknown, wait: { attempt: number; of: number; inSeconds: number }) => void;
  quietly?: (e: unknown) => boolean;
  quietTries?: number;
  budget?: TryBudget;
}

export const pause = (ms: number, signal: AbortSignal): Promise<void> => new Promise((done) => {
  if (signal.aborted) return done();
  const timer = setTimeout(() => { signal.removeEventListener("abort", stop); done(); }, ms);
  const stop = (): void => { clearTimeout(timer); done(); };
  signal.addEventListener("abort", stop, { once: true });
});

export const backoffMs = (retry: number, random: () => number = Math.random): number => Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** (retry - 1)) * (0.75 + random() * 0.5);

export const freshBudget = (): TryBudget => ({ tries: 0, waitedMs: 0 });

export async function withRetries<T>(call: () => Promise<T>, o: Tries): Promise<T> {
  const of = Math.max(1, Math.floor(o.attempts ?? MAX_ATTEMPTS)), sleep = o.sleep ?? pause;
  const budget = o.budget ?? freshBudget();
  let quiet = 0;
  for (;;) {
    budget.tries++;
    try { return await call(); }
    catch (e) {
      if (o.signal.aborted) throw e;
      if (o.quietly?.(e) && quiet < (o.quietTries ?? 0)) { quiet++; budget.tries--; continue; }
      if (!o.worth(e) || budget.tries >= of) throw e;
      const asked = e instanceof ProviderError ? e.retryAfterMs : undefined;
      const ms = asked ?? backoffMs(budget.tries, o.random);
      if (budget.waitedMs + ms > MOST_WAIT_MS) throw e;
      budget.waitedMs += ms;
      o.told?.(e, { attempt: budget.tries + 1, of, inSeconds: Math.max(1, Math.ceil(ms / 1000)) });
      await sleep(ms, o.signal);
      if (o.signal.aborted) throw e;
    }
  }
}

export class RetryProvider implements Provider {
  readonly retries = true as const;

  constructor(private readonly inner: Provider, private readonly o: RetryOptions = {}) {}

  get readsPdf(): boolean { return this.inner.readsPdf === true; }

  async stream(req: ModelRequest, signal: AbortSignal, on: StreamHandlers): Promise<ModelReply> {
    let spoke = false;
    const watched: StreamHandlers = { ...on, text: (d) => { spoke = true; on.text(d); }, thought: (d) => { spoke = true; on.thought(d); }, toolStarted: (id, n) => { spoke = true; on.toolStarted(id, n); } };
    const asked = async (): Promise<ModelReply> => {
      const reply = await this.inner.stream(req, signal, watched);
      if (!spoke && !reply.content.trim() && !reply.calls.length) throw new EmptyAnswer();
      return reply;
    };
    return this.#paidEmpty(withRetries(asked, this.#tries(signal, on, (e) => !spoke && retryable(e), EMPTY_STREAM_RETRIES)));
  }

  complete(system: string, user: string, signal: AbortSignal, on: CallHandlers = {}): Promise<string> {
    return this.#paidEmpty(withRetries(() => this.inner.complete(system, user, signal), this.#tries(signal, on, retryable, EMPTY_CALL_RETRIES)));
  }

  async #paidEmpty<T>(work: Promise<T>): Promise<T> {
    try { return await work; }
    catch (e) { throw e instanceof EmptyAnswer && this.#billing() === "metered" ? new EmptyAnswer(true) : e; }
  }

  #billing(): Billing {
    const billing = this.o.billing;
    return typeof billing === "function" ? billing() : billing ?? "metered";
  }

  #tries(signal: AbortSignal, on: CallHandlers, worth: (e: unknown) => boolean, emptyTries: number): Tries {
    const billing = this.#billing();
    let told = 0;
    const toldEmpty = (e: unknown): boolean => billing === "capped" && e instanceof EmptyAnswer && told++ < emptyTries;
    return {
      ...this.o, billing, signal, ...(on.budget ? { budget: on.budget } : {}),
      worth: (e) => worth(e) || toldEmpty(e),
      quietly: (e) => e instanceof EmptyAnswer, quietTries: billing === "free" ? emptyTries : 0,
      told: (e, w) => on.retry?.({ reason: reasonOf(e), ...w }),
    };
  }
}
