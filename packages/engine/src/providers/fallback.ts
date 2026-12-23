import { ProviderError } from "./provider-error.ts";
import type { ModelReply, ModelRequest, Provider, RetryInfo, StreamHandlers } from "../types.ts";
import { RetryProvider, type RetryOptions } from "./retry.ts";

export function worthAnother(e: unknown): boolean {
  if (e instanceof ProviderError) return e.status === undefined || e.status === 408 || e.status === 429 || e.status >= 500;
  return e instanceof TypeError || (e instanceof Error && /fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|network|socket/i.test(e.message));
}

export interface Link { name: string; provider: Provider }

export class FallbackProvider implements Provider {
  readonly retries = true as const;
  private readonly chain: readonly Link[];

  constructor(chain: readonly Link[], private readonly told?: (message: string) => void, retry: RetryOptions = {}) {
    if (!chain.length) throw new Error("a fallback chain needs at least one model");
    this.chain = chain.map((l) => ({ name: l.name, provider: l.provider.retries ? l.provider : new RetryProvider(l.provider, retry) }));
  }

  get readsPdf(): boolean { return this.chain[0]!.provider.readsPdf === true; }

  async stream(req: ModelRequest, signal: AbortSignal, on: StreamHandlers): Promise<ModelReply> {
    let last: unknown;
    for (const [i, link] of this.chain.entries()) {
      let spoke = false;
      const watched: StreamHandlers = { ...on, text: (d) => { spoke = true; on.text(d); }, thought: (d) => { spoke = true; on.thought(d); }, toolStarted: (id, n) => { spoke = true; on.toolStarted(id, n); } };
      try { return await link.provider.stream(req, signal, watched); }
      catch (e) {
        last = e;
        if (spoke || signal.aborted || !worthAnother(e) || i === this.chain.length - 1) throw e;
        this.told?.(`${link.name} could not be reached (${e instanceof Error ? e.message.slice(0, 120) : "unknown"}). Using ${this.chain[i + 1]!.name} for this message.`);
      }
    }
    throw last;
  }

  async complete(system: string, user: string, signal: AbortSignal, on?: { retry?: (info: RetryInfo) => void }): Promise<string> {
    let last: unknown;
    for (const [i, link] of this.chain.entries()) {
      try { return await link.provider.complete(system, user, signal, on); }
      catch (e) { last = e; if (signal.aborted || !worthAnother(e) || i === this.chain.length - 1) throw e; }
    }
    throw last;
  }
}
