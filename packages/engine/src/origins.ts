import type { PermMode } from "@navvied/protocol";

export const originsOf = (origin: string | undefined): readonly string[] => (origin ? [origin] : []);

export const joinedOrigins = (...lists: (readonly string[] | undefined)[]): string[] => [...new Set(lists.flatMap((list) => list ?? []))];

export interface OriginList {
  stands(origin: string): boolean;
  whenRemoved(origin: string, tell: () => void): () => void;
}

const NO_DEVICES: OriginList = { stands: () => false, whenRemoved: () => () => undefined };

export class OriginBook {
  constructor(private readonly list: OriginList = NO_DEVICES) {}

  allows(origins: readonly string[]): boolean {
    return origins.every((origin) => this.list.stands(origin));
  }

  whenRemoved(origin: string, tell: () => void): () => void {
    return this.list.whenRemoved(origin, tell);
  }
}

export class OriginWatch {
  readonly #held = new Map<string, () => void>();
  readonly #gone = new Set<string>();

  constructor(private readonly book: OriginBook, private readonly removed: (origin: string) => void) {}

  hold(origins: readonly string[]): void {
    for (const origin of origins) {
      if (this.#held.has(origin) || this.#gone.has(origin)) continue;
      this.#held.set(origin, () => undefined);
      const stop = this.book.whenRemoved(origin, () => {
        this.#held.delete(origin);
        this.#gone.add(origin);
        this.removed(origin);
      });
      if (this.#held.has(origin)) this.#held.set(origin, stop);
    }
  }

  release(): void {
    for (const stop of this.#held.values()) stop();
    this.#held.clear();
  }
}

export class OriginWork {
  readonly #watch: OriginWatch;
  readonly #atWork: Set<string>;
  readonly #helpers = new Map<string, readonly string[]>();
  readonly #goingOn = new Set<string>();

  constructor(readonly book: OriginBook, removed: () => void, private readonly born: readonly string[] = []) {
    this.#watch = new OriginWatch(book, removed);
    this.#atWork = new Set(born);
  }

  bornWith(origins: readonly string[]): string[] {
    return joinedOrigins(this.born, origins);
  }

  hold(origins: readonly string[]): void {
    this.#watch.hold(origins);
  }

  turnBegins(): void {
    this.#atWork.clear();
    for (const origin of this.born) this.#atWork.add(origin);
  }

  atWorkOn(origins: readonly string[] | undefined): void {
    for (const origin of origins ?? []) this.#atWork.add(origin);
    this.hold(origins ?? []);
  }

  current(): readonly string[] {
    return joinedOrigins([...this.#atWork], ...[...this.#goingOn].map((id) => this.#helpers.get(id)));
  }

  allowedNow(): boolean {
    return this.book.allows(this.current());
  }

  helperStarted(id: string): void {
    this.helperTakenUp(id, this.current());
  }

  helperTakenUp(id: string, origins: readonly string[]): void {
    this.#helpers.set(id, origins);
    this.hold(origins);
  }

  behindHelper(id: string): readonly string[] | undefined { return this.#helpers.get(id); }

  workGoesOn(id: string): void {
    this.helperStarted(id);
    this.#goingOn.add(id);
  }

  takeRemovedWork(): string[] {
    const removed = [...this.#goingOn].filter((id) => !this.book.allows(this.#helpers.get(id) ?? []));
    for (const id of removed) this.#goingOn.delete(id);
    return removed;
  }

  helperJoined(id: string, origins: readonly string[]): void {
    const behind = this.#helpers.get(id);
    if (behind) this.#helpers.set(id, joinedOrigins(behind, origins));
    this.hold(origins);
  }

  helperEnded(id: string): readonly string[] {
    const behind = this.#helpers.get(id) ?? [];
    this.#helpers.delete(id);
    this.#goingOn.delete(id);
    return behind;
  }

  release(): void {
    this.#watch.release();
  }
}

export class RememberedAllows {
  readonly #from = new Map<string, readonly string[]>();

  constructor(private readonly book: OriginBook) {}

  allow(kind: string, origin: string | undefined): void {
    this.#from.set(kind, originsOf(origin));
  }

  has(kind: string): boolean {
    const origins = this.#from.get(kind);
    return origins !== undefined && this.book.allows(origins);
  }
}

export class ChosenMode {
  #lent: { before: PermMode; chosen: PermMode; by: Set<string> } | undefined;
  #own: PermMode = "auto";

  constructor(private readonly book: OriginBook) {}

  get current(): PermMode {
    if (!this.#lent) return this.#own;
    return this.book.allows([...this.#lent.by]) ? this.#lent.chosen : this.#lent.before;
  }

  get lentBy(): readonly string[] { return [...(this.#lent?.by ?? [])]; }

  choose(next: PermMode, origins: readonly string[]): void {
    if (!origins.length) {
      this.#lent = undefined;
      this.#own = next;
    } else if (next !== this.current) {
      const by = new Set([...(this.#lent?.by ?? []), ...origins]);
      this.#lent = { before: this.#lent?.before ?? this.#own, chosen: next, by };
    }
  }
}
