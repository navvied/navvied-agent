import type { ModelFault } from "@navvied/protocol";
import { ModelSilent, netFault } from "./net.ts";
import { EmptyAnswer, ProviderError } from "./provider-error.ts";
import type { CallHandlers, ModelReply, ModelRequest, Provider, StreamHandlers } from "../types.ts";
import { RetryProvider, freshBudget, type RetryOptions } from "./retry.ts";
import { MODEL_WORDS } from "../model-words.ts";

export function worthAnother(e: unknown): boolean {
  if (e instanceof EmptyAnswer) return !e.paid;
  if (e instanceof ProviderError) return e.spent ? e.modelSpent : e.status === undefined || e.status === 408 || e.status === 429 || e.status >= 500;
  return netFault(e) !== undefined;
}

export interface Link { id: string; name: string; provider: Provider }

export class ChainFailed extends ProviderError {
  constructor(message: string, readonly last: unknown) {
    super(message);
    this.name = "ChainFailed";
  }

  override limitOverIn(now: number): number | undefined { return this.last instanceof ProviderError ? this.last.limitOverIn(now) : undefined; }

  override get fault(): ModelFault { return this.last instanceof ProviderError ? this.last.fault : netFault(this.last) ?? "answered"; }
}

const failedLine = (name: string, e: unknown): string => (e instanceof EmptyAnswer || e instanceof ModelSilent ? e.words(name) : e instanceof Error ? e.message : String(e));
const reasonOf = (e: unknown): string => (e instanceof ProviderError && e.modelSpent ? MODEL_WORDS.limitUsedUp : e instanceof EmptyAnswer ? MODEL_WORDS.sentBackNothing : MODEL_WORDS.couldNotBeReached);

export interface SpentBook {
  spentOn(model: string): string | undefined;
  markSpent(model: string, day: string): void;
}

export const utcDay = (at: Date = new Date()): string => at.toISOString().slice(0, 10);

export class MemorySpentBook implements SpentBook {
  readonly #marks = new Map<string, string>();
  spentOn(model: string): string | undefined { return this.#marks.get(model); }
  markSpent(model: string, day: string): void { this.#marks.set(model, day); }
}

export interface FallbackOptions extends RetryOptions { today?: () => string; spent?: SpentBook }

type Failed = { link: Link; e: unknown };

export class FallbackProvider implements Provider {
  readonly retries = true as const;
  private readonly chain: readonly Link[];
  readonly #today: () => string;
  readonly #spent: SpentBook;

  constructor(chain: readonly Link[], private readonly told?: (message: string) => void, o: FallbackOptions = {}) {
    if (!chain.length) throw new Error("a fallback chain needs at least one model");
    const { today, spent, ...retry } = o;
    this.#today = today ?? (() => utcDay());
    this.#spent = spent ?? new MemorySpentBook();
    this.chain = chain.map((l) => ({ id: l.id, name: l.name, provider: l.provider.retries ? l.provider : new RetryProvider(l.provider, retry) }));
  }

  get readsPdf(): boolean { return this.chain[0]!.provider.readsPdf === true; }

  stream(req: ModelRequest, signal: AbortSignal, on: StreamHandlers): Promise<ModelReply> {
    const budget = on.budget ?? freshBudget();
    return this.#walk(signal, (link, spoke) => link.provider.stream(req, signal, { ...on, budget, text: (d) => { spoke(); on.text(d); }, thought: (d) => { spoke(); on.thought(d); }, toolStarted: (id, n) => { spoke(); on.toolStarted(id, n); } }));
  }

  complete(system: string, user: string, signal: AbortSignal, on: CallHandlers = {}): Promise<string> {
    const budget = on.budget ?? freshBudget();
    return this.#walk(signal, (link) => link.provider.complete(system, user, signal, { ...on, budget }));
  }

  #usable(): Link[] {
    const day = this.#today();
    const left = this.chain.filter((l) => this.#spent.spentOn(l.id) !== day);
    return left.length ? left : [this.chain.at(-1)!];
  }

  #say(failed: readonly Failed[], answered: Link): void {
    for (const { link, e } of failed) {
      if (e instanceof ProviderError && e.modelSpent) this.told?.(MODEL_WORDS.switchedForLimit(answered.name, link.name));
      else if (e instanceof EmptyAnswer) this.told?.(MODEL_WORDS.sentNothingUsing(link.name, answered.name));
      else this.told?.(MODEL_WORDS.usingInstead(link.name, e instanceof Error ? e.message.slice(0, 120) : "unknown", answered.name));
    }
  }

  async #walk<T>(signal: AbortSignal, call: (link: Link, spoke: () => void) => Promise<T>): Promise<T> {
    const links = this.#usable();
    const failed: Failed[] = [];
    for (const [i, link] of links.entries()) {
      let spoke = false;
      const speaking = (): void => { if (!spoke) this.#say(failed.splice(0), link); spoke = true; };
      try {
        const got = await call(link, speaking);
        speaking();
        return got;
      } catch (e) {
        if (e instanceof ProviderError && e.modelSpent) this.#spent.markSpent(link.id, this.#today());
        if (spoke || signal.aborted) throw e;
        if (!worthAnother(e) || i === links.length - 1) throw failed.length ? new ChainFailed(MODEL_WORDS.alsoTried(failedLine(link.name, e), failed.map((f) => `${f.link.name} (${reasonOf(f.e)})`)), e) : e;
        failed.push({ link, e });
      }
    }
    throw new Error("a fallback chain needs at least one model");
  }
}
