import { ProviderError, type Provider } from "@navvied/engine";
import type { ModelReply, ModelRequest, StreamHandlers } from "@navvied/engine";
import type { ResolvedModel } from "./config.ts";
import type { Result } from "@navvied/protocol";

const NOT_WORTH_ANOTHER_TRY = 401;

export class LiveProvider implements Provider {
  readonly readsPdf?: boolean;
  readonly retries?: true;
  #kept: { signature: string; provider: Provider } | undefined;

  constructor(private readonly resolve: () => Result<ResolvedModel>, private readonly build: (m: ResolvedModel) => Provider, first: ResolvedModel, retries = false) {
    if (first.pdf) this.readsPdf = true;
    if (retries) this.retries = true;
  }

  #current(): Provider {
    const now = this.resolve();
    if (!now.ok) throw new ProviderError(now.error, NOT_WORTH_ANOTHER_TRY);
    const signature = JSON.stringify([now.value.provider, now.value.api, now.value.signIn, now.value.adc, now.value.window]);
    if (this.#kept?.signature !== signature) this.#kept = { signature, provider: this.build(now.value) };
    return this.#kept.provider;
  }

  async stream(req: ModelRequest, signal: AbortSignal, on: StreamHandlers): Promise<ModelReply> { return this.#current().stream(req, signal, on); }
  async complete(system: string, user: string, signal: AbortSignal, on?: Parameters<Provider["complete"]>[3]): Promise<string> { return this.#current().complete(system, user, signal, on); }
}
