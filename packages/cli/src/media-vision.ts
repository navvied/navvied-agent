import { existsSync } from "node:fs";
import { ChatCompletionsProvider, ProviderError, type ModelReply, type ModelRequest, type Provider, type StreamHandlers } from "@navvied/engine";
import type { RunningServer } from "./llama-server.ts";
import type { StartModelServer } from "./model-servers.ts";
import type { LocalVisionConfig } from "./media-config.ts";

const WINDOW = 8192;
const ALIAS = "vision";

export interface LocalVisionOptions {
  start: StartModelServer;
  /** How long the server is kept after its last question. */
  idleMs?: number;
}

/**
 * A model that looks at pictures, run on this computer by the program's own model server, on the processor alone. The server is started by the first question, kept for a
 * while for the next ones, and stopped when it is idle or when this program ends, so nothing runs while nobody looks at anything.
 */
export class LocalVision implements Provider {
  readonly #c: LocalVisionConfig;
  readonly #o: LocalVisionOptions;
  #up: Promise<{ server: RunningServer; chat: ChatCompletionsProvider } | { error: string }> | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #busy = 0;

  constructor(c: LocalVisionConfig, o: LocalVisionOptions) { this.#c = c; this.#o = o; }

  /** Whether the program and both files are there: until they are, no one is offered a model that cannot run. */
  get ready(): boolean { return [this.#c.server, this.#c.model, this.#c.mmproj].every((p) => existsSync(p)); }

  async #chat(): Promise<ChatCompletionsProvider> {
    this.#up ??= (async () => {
      const server = await this.#o.start("vision", { binary: this.#c.server, model: this.#c.model, mmproj: this.#c.mmproj, window: WINDOW, layers: 0, alias: ALIAS });
      if ("error" in server) return server;
      void server.exited.then(() => { this.#up = undefined; });
      return { server, chat: new ChatCompletionsProvider({ baseUrl: `${server.url}/v1`, model: ALIAS, reasoning: "none" }) };
    })();
    const up = await this.#up;
    if ("error" in up) { this.#up = undefined; throw new ProviderError(up.error); }
    return up.chat;
  }

  async #use<T>(f: (p: ChatCompletionsProvider) => Promise<T>): Promise<T> {
    clearTimeout(this.#timer);
    this.#busy++;
    try { return await f(await this.#chat()); } finally {
      this.#busy--;
      if (!this.#busy) { this.#timer = setTimeout(() => { void this.close(); }, this.#o.idleMs ?? 120_000); this.#timer.unref?.(); }
    }
  }

  stream(req: ModelRequest, signal: AbortSignal, on: StreamHandlers): Promise<ModelReply> { return this.#use((p) => p.stream(req, signal, on)); }
  complete(system: string, user: string, signal: AbortSignal): Promise<string> { return this.#use((p) => p.complete(system, user, signal)); }

  async close(): Promise<void> {
    clearTimeout(this.#timer);
    const up = await this.#up;
    this.#up = undefined;
    if (up && !("error" in up)) await up.server.stop();
  }
}
