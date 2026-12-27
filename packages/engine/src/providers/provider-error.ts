import type { ModelFault } from "@navvied/protocol";
import { MODEL_WORDS } from "../model-words.ts";

const SPENT = /budget_exhausted|daily_limit|model_limit|used all it may|used up/i;
const MODEL_SPENT = /model_limit/;

export class ProviderError extends Error {
  readonly spent: boolean;
  readonly modelSpent: boolean;
  constructor(message: string, readonly status?: number, readonly retryAfterMs?: number) {
    const spent = status === 429 && SPENT.test(message);
    super(spent ? `This is not a slow-down: ${/"message"\s*:\s*"([^"]+)"/.exec(message)?.[1] ?? message} Trying again will not help.` : message);
    this.name = "ProviderError";
    this.spent = spent;
    this.modelSpent = spent && MODEL_SPENT.test(message);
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
