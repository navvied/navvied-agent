import type { ModelFault } from "@navvied/protocol";
import { MODEL_WORDS } from "../model-words.ts";

const SPENT = /budget_exhausted|daily_limit|model_limit|used all it may|used up/i;
const MODEL_SPENT = /model_limit/;
const DAY_SPENT = /daily_limit|model_limit/;
const DAY_MS = 24 * 60 * 60_000;
export const dayOverMs = (now: number): number => DAY_MS - (now % DAY_MS);

export class ProviderError extends Error {
  readonly spent: boolean;
  readonly modelSpent: boolean;
  private readonly said: string;
  constructor(message: string, readonly status?: number, readonly retryAfterMs?: number) {
    const spent = status === 429 && SPENT.test(message);
    super(spent ? `This is not a slow-down: ${/"message"\s*:\s*"([^"]+)"/.exec(message)?.[1] ?? message} Trying again will not help.` : message);
    this.name = "ProviderError";
    this.said = message;
    this.spent = spent;
    this.modelSpent = spent && MODEL_SPENT.test(message);
  }

  limitOverIn(now: number): number | undefined {
    if (this.status !== 429) return undefined;
    return this.retryAfterMs ?? (this.spent && DAY_SPENT.test(this.said) ? dayOverMs(now) : undefined);
  }

  get fault(): ModelFault { return this.spent ? "spent" : "answered"; }
}

export class EmptyAnswer extends ProviderError {
  constructor(readonly paid = false) {
    super("the model returned an empty answer");
    this.name = "EmptyAnswer";
  }

  override get fault(): ModelFault { return "empty"; }

  words(model: string): string { return MODEL_WORDS.sentNothing(model); }
}
