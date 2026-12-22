import { STATE_WORDS } from "@navvied/engine";
import type { EngineEvent } from "@navvied/protocol";

export interface Link {
  call<E extends EngineEvent["ev"]>(ev: E, cmd: object): Promise<Extract<EngineEvent, { ev: E }> | string>;
  send(cmd: object): void;
  watch(fn: (e: EngineEvent) => void): () => void;
}

export type ToHub = (cmd: object, reply: (e: EngineEvent) => void) => void;

type Waiter = { ev: string; resolve: (answer: never) => void };

const LONGEST_ANSWER_MS = 5 * 60_000;

const SCREEN_ONLY = (ev: string): boolean => ev === "machine" || ev === "tool.setup" || ev === "computer.state" || ev.startsWith("account") || ev === "providers" || ev === "endpoints" || ev === "endpoint.models" || ev === "provider.models" || ev.startsWith("local.");

export class HubLink implements Link {
  #calls: Waiter[] = [];
  #asks: Waiter[] = [];
  #watchers = new Set<(e: EngineEvent) => void>();

  constructor(private readonly toHub: ToHub, private readonly unclaimed: (e: EngineEvent) => void, private readonly answerWithinMs: number = LONGEST_ANSWER_MS, private readonly answered: "by name" | "to the request" = "by name") {}

  send(cmd: object): void { this.toHub(cmd, this.unclaimed); }

  ask<E extends EngineEvent["ev"]>(ev: E, cmd: object, then: (e: Extract<EngineEvent, { ev: E }>) => void): void {
    this.#await(this.#asks, { ev, resolve: then as (answer: never) => void }, cmd, () => false);
  }

  call<E extends EngineEvent["ev"]>(ev: E, cmd: object): Promise<Extract<EngineEvent, { ev: E }> | string> {
    return new Promise((resolve) => {
      const waiter: Waiter = { ev, resolve: (answer: Extract<EngineEvent, { ev: E }> | string) => { clearTimeout(timer); resolve(answer); } };
      const timer = setTimeout(() => { if (this.#over(this.#calls, waiter)) resolve(STATE_WORDS.noAnswer); }, this.answerWithinMs);
      this.#await(this.#calls, waiter, cmd, (msg) => { (waiter.resolve as (answer: string) => void)(msg); return true; });
    });
  }

  #await(list: Waiter[], waiter: Waiter, cmd: object, claim: (refusal: string) => boolean): void {
    list.push(waiter);
    this.toHub(cmd, (e) => {
      if (this.answered === "to the request" && e.ev === waiter.ev && this.#over(list, waiter)) (waiter.resolve as (answer: EngineEvent) => void)(e);
      if (!(e.ev === "error" && this.#over(list, waiter) && claim(e.msg))) this.unclaimed(e);
    });
  }

  #over(list: Waiter[], waiter: Waiter): boolean {
    const at = list.indexOf(waiter);
    if (at >= 0) list.splice(at, 1);
    return at >= 0;
  }

  watch(fn: (e: EngineEvent) => void): () => void {
    this.#watchers.add(fn);
    return () => { this.#watchers.delete(fn); };
  }

  onEvent(e: EngineEvent): boolean {
    for (const fn of this.#watchers) fn(e);
    if (this.answered === "to the request") return SCREEN_ONLY(e.ev);
    if (e.ev === "error") {
      const first = this.#calls.shift();
      if (!first) return false;
      (first.resolve as (answer: string) => void)(e.msg);
      return true;
    }
    for (const list of [this.#calls, this.#asks]) {
      for (const w of list.filter((x) => x.ev === e.ev)) { list.splice(list.indexOf(w), 1); (w.resolve as (answer: EngineEvent) => void)(e); }
    }
    return SCREEN_ONLY(e.ev);
  }
}
