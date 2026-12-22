import type { EngineEvent } from "@navvied/protocol";
import { viewEngine, type EngineAddress, type EngineView, type Seen } from "./engine-view.ts";
import type { IO } from "./io.ts";
import { reachEngine } from "./reach-engine.ts";

export interface WindowHooks {
  event(e: EngineEvent): void;
  questions: boolean;
  conversation(): string | undefined;
  launch(conversation: string | undefined): object;
  lost(error: Error): void;
}

type Reply = (e: EngineEvent) => void;

export class EngineWindow {
  #view: EngineView | undefined;
  #left = false;
  #ready = false;
  #waiting: [object, Reply][] = [];

  constructor(private readonly io: IO, private readonly hooks: WindowHooks) {}

  async join(): Promise<void> {
    const at: EngineAddress = await (this.io.reach?.() ?? reachEngine(this.io.env));
    const seen = this.#view?.seen(), open = this.hooks.conversation();
    const back = seen !== undefined && await this.#connect(at, { ...seen, ...(open ? { open } : {}) });
    if (!back) {
      await this.#connect(at, "from now on");
      await this.look(this.hooks.launch(open));
    }
    this.#ready = true;
    for (const [cmd, reply] of this.#waiting.splice(0)) this.send(cmd, reply);
  }

  look(view: object): Promise<void> {
    return new Promise((done) => { this.#view!.send(view, (e) => {
      this.hooks.event(e);
      if (e.ev === "viewing" || e.ev === "error") done();
    }); });
  }

  send(cmd: object, reply: Reply): void {
    if (this.#ready && this.#view?.connected()) this.#view.send(cmd, reply); else this.#waiting.push([cmd, reply]);
  }

  leave(): void {
    this.#left = true;
    this.#view?.close();
  }

  async #connect(at: EngineAddress, from: Seen | "from now on"): Promise<boolean> {
    const known = Promise.withResolvers<void>();
    let another = false;
    const view = await viewEngine(at, {
      event: (e) => {
        if (e.ev === "synced") known.resolve();
        if (!another && !this.#left) this.hooks.event(e);
      },
      lost: () => {
        known.resolve();
        if (!another) void this.#comeBack();
      },
      fresh: () => { another = true; },
    }, from);
    await known.promise;
    if (another) { view.close(); return false; }
    this.#view = view;
    if (this.hooks.questions) view.send({ cmd: "window", questions: true }, this.hooks.event);
    return true;
  }

  async #comeBack(): Promise<void> {
    this.#ready = false;
    if (this.#left) return;
    try { await this.join(); } catch (error) { this.hooks.lost(error instanceof Error ? error : new Error(String(error))); }
  }
}
