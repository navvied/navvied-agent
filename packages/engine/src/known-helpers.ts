import type { HelperTask } from "./apart.ts";
import { isText, optional, shaped } from "./state-shape.ts";

export interface KnownHelper { id: string; what: string; conversation: string; agent?: string; copy?: string }

export const MOST_KNOWN = 100;
const isKnown = shaped({ id: isText, what: isText, conversation: isText, agent: optional(isText), copy: optional(isText) });
export const knownHelpersOf = (raw: unknown): KnownHelper[] => (Array.isArray(raw) ? raw.filter((helper): helper is KnownHelper => isKnown(helper)) : []);

const numberIn = (called: string): string | undefined => /\d+/.exec(called)?.[0];

export class KnownHelpers {
  #list: KnownHelper[] = [];

  constructor(private readonly forgotten: (conversation: string) => void) {}

  get names(): string[] { return this.#list.map((helper) => helper.id); }

  called(name: string): KnownHelper | undefined {
    const number = numberIn(name);
    return this.#list.find((helper) => helper.id === name) ?? (number ? this.#list.find((helper) => numberIn(helper.id) === number) : undefined);
  }

  keep(id: string, what: string, { conversation, agent, copy }: HelperTask): void {
    this.#list = [...this.#list.filter((helper) => helper.id !== id), { id, what, conversation, ...(agent ? { agent } : {}), ...(copy ? { copy } : {}) }];
    for (const old of this.#list.splice(0, Math.max(0, this.#list.length - MOST_KNOWN))) this.forgotten(old.conversation);
  }

  restore(kept: readonly KnownHelper[]): void { this.#list = [...kept]; }

  saved(): KnownHelper[] { return this.#list; }
}
