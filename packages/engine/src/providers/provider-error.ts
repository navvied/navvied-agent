const SPENT = /budget_exhausted|daily_limit|used all it may|used up/i;

export class ProviderError extends Error {
  readonly spent: boolean;
  constructor(message: string, readonly status?: number, readonly retryAfterMs?: number) {
    const spent = status === 429 && SPENT.test(message);
    super(spent ? `This is not a slow-down: ${/"message"\s*:\s*"([^"]+)"/.exec(message)?.[1] ?? message} Trying again will not help.` : message);
    this.name = "ProviderError";
    this.spent = spent;
  }
}
