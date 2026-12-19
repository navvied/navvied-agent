import { OriginBook, type OriginList } from "../src/origins.ts";

export class TestDevices implements OriginList {
  readonly #removed = new Set<string>();
  readonly #waiting = new Map<string, Set<() => void>>();
  readonly book = new OriginBook(this);

  stands(origin: string): boolean {
    return !this.#removed.has(origin);
  }

  whenRemoved(origin: string, tell: () => void): () => void {
    const listeners = this.#waiting.get(origin) ?? new Set<() => void>();
    const listener = (): void => tell();
    this.#waiting.set(origin, listeners.add(listener));
    if (this.#removed.has(origin)) tell();
    return () => { listeners.delete(listener); };
  }

  removeUnheard(origin: string): void {
    this.#removed.add(origin);
  }

  remove(origin: string): void {
    this.#removed.add(origin);
    const listeners = [...(this.#waiting.get(origin) ?? [])];
    this.#waiting.delete(origin);
    for (const tell of listeners) tell();
  }
}
