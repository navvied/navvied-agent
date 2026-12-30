export interface Order {
  thread: string;
  by: string;
  to: string;
  name: string;
  text: string;
  at: number;
  under: string[];
  watch?: true;
  group?: string;
  answer?: string;
  delivered?: true;
  told?: true;
}

export const keyOf = (thread: string, to: string): string => `${thread}>${to}`;
export const orderKey = (order: Pick<Order, "thread" | "to">): string => keyOf(order.thread, order.to);

export class Orders {
  readonly #open = new Map<string, Order>();

  constructor(private readonly changed: () => void, kept: readonly Order[] = []) { for (const order of kept) this.#open.set(orderKey(order), order); }

  all(): Order[] { return [...this.#open.values()]; }
  at(key: string): Order | undefined { return this.#open.get(key); }
  of(thread: string | undefined, to: string): Order | undefined { return thread === undefined ? undefined : this.#open.get(keyOf(thread, to)); }
  by(agent: string): Order[] { return this.all().filter((order) => order.by === agent); }
  to(agent: string): Order[] { return this.all().filter((order) => order.to === agent); }
  under(agent: string, serves: ReadonlySet<string>): Order[] { return this.by(agent).filter((order) => order.under.some((request) => serves.has(request))); }
  group(id: string): Order[] { return this.all().filter((order) => order.group === id); }

  open(order: Order): void { this.#open.set(orderKey(order), order); this.changed(); }

  change(order: Order, fields: Partial<Order>): void {
    if (this.#open.get(orderKey(order)) !== order) return;
    Object.assign(order, fields);
    this.changed();
  }

  leaveGroup(order: Order): void { delete order.group; this.changed(); }

  close(order: Order): boolean {
    if (this.#open.get(orderKey(order)) !== order) return false;
    this.#open.delete(orderKey(order));
    this.changed();
    return true;
  }
}
