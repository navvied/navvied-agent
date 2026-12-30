import { PERM_MODES, type PermMode } from "@navvied/protocol";
import { HELPER_WORDS } from "./helper-words.ts";
import { isFlag, isNumber, isText, listOf, oneOf, optional, shaped } from "./state-shape.ts";
import type { Message, SessionState, SessionStore } from "./types.ts";

export const MOST_CRASHES = 3;
export const TOO_OLD_MS = 24 * 60 * 60 * 1000;

export interface HelperTask { prompt: string; agent?: string; mode: PermMode; modeFrom: readonly string[]; conversation: string; copy?: string }

export interface ApartWork { id: string; what: string; at: number; crashes: number; closed?: true; origins: readonly string[]; answer?: string; task?: HelperTask }

const isTask = shaped({ prompt: isText, agent: optional(isText), mode: oneOf(...PERM_MODES), modeFrom: listOf(isText), conversation: isText, copy: optional(isText) });
const isWork = shaped({ id: isText, what: isText, at: isNumber, crashes: isNumber, closed: optional(isFlag), origins: listOf(isText), answer: optional(isText), task: optional(isTask) });

export const apartWorkOf = (raw: unknown): ApartWork[] => (Array.isArray(raw) ? raw.filter((work): work is ApartWork => isWork(work)) : []);

const numberOf = (id: string): number => Number(/\d+$/.exec(id)?.[0] ?? 0);

export class WorkApart {
  readonly #works = new Map<string, ApartWork>();
  readonly #left = new Set<string>();
  readonly #last = { helper: 0, work: 0 };

  constructor(private readonly changed: () => void) {}

  get size(): number { return this.#works.size; }

  get ids(): string[] { return [...this.#works.keys()]; }

  #seen(id: string): void { const kind = id.startsWith("helper") ? "helper" : "work"; this.#last[kind] = Math.max(this.#last[kind], numberOf(id)); }

  name(kind: "helper" | "work"): string { return `${kind}${++this.#last[kind]}`; }

  start(kind: "helper" | "work", what: string, task?: HelperTask, id = this.name(kind)): ApartWork {
    const work: ApartWork = { id, what, at: Date.now(), crashes: 0, origins: [], ...(task ? { task } : {}) };
    this.#works.set(work.id, work);
    this.changed();
    return work;
  }

  answered(work: ApartWork, answer: string, origins: readonly string[]): void { Object.assign(work, { answer, origins }); }

  get(id: string): ApartWork | undefined { return this.#works.get(id); }

  over(id: string): void { if (this.#works.delete(id)) this.changed(); }

  restore(works: readonly ApartWork[], named: readonly string[] = []): void {
    this.#works.clear();
    this.#left.clear();
    this.#last.helper = this.#last.work = 0;
    for (const id of named) this.#seen(id);
    for (const work of works) {
      this.#works.set(work.id, { ...work });
      this.#left.add(work.id);
      this.#seen(work.id);
    }
    this.changed();
  }

  takeLeft(): ApartWork[] {
    const left = [...this.#left].flatMap((id) => this.#works.get(id) ?? []);
    this.#left.clear();
    for (const work of left) {
      if (work.closed) delete work.closed; else work.crashes++;
    }
    return left;
  }

  putDown(): void { for (const work of this.#works.values()) if (!this.#left.has(work.id)) work.closed = true; }

  saved(originsOf: (work: ApartWork) => readonly string[]): ApartWork[] {
    return [...this.#works.values()].map((work) => ({ ...work, origins: originsOf(work) }));
  }
}

export function whyNotAgain(work: ApartWork, lastSaved: number): string | undefined {
  if (!work.task) return HELPER_WORDS.cutOff(work);
  if (work.crashes >= MOST_CRASHES) return HELPER_WORDS.crashed(work);
  return Date.now() - Math.max(work.at, lastSaved) > TOO_OLD_MS ? HELPER_WORDS.tooOld(work) : undefined;
}

export class KeptFromNow implements SessionStore {
  #last: [string, Message[], SessionState | undefined] | undefined;
  #store: SessionStore | undefined;
  #from: SessionStore | undefined;

  save(id: string, messages: Message[], state?: SessionState): void {
    if (this.#store) this.#store.save(id, messages, state); else this.#last = [id, messages, state];
  }

  load(id: string): Message[] | null { return (this.#store ?? this.#from)?.load(id) ?? (this.#last?.[0] === id ? structuredClone(this.#last[1]) : null); }

  reads(store: SessionStore): void { this.#from = store; }

  keepIn(store: SessionStore | undefined): void {
    if (!store) return;
    this.#store = store;
    if (this.#last) store.save(...this.#last);
    this.#last = undefined;
  }
}
