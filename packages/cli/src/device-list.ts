import type { DeviceListItem } from "@navvied/protocol";
import type { AccountDevice } from "./computer-events.ts";
import type { DeviceStore } from "./devices.ts";
import { plainName } from "./plain-name.ts";

export type KnownDevice = Omit<DeviceListItem, "here" | "removable">;

const ACCOUNT_PREFIX = "account:";

export const accountDeviceId = (key: string): string => `${ACCOUNT_PREFIX}${key}`;

export const isAccountDevice = (id: string): boolean => id.startsWith(ACCOUNT_PREFIX);

export const accountKeyOf = (id: string): string => id.slice(ACCOUNT_PREFIX.length);

export const mayRemove = (id: string): boolean => !id.startsWith(ACCOUNT_PREFIX);

export const listedFor = (devices: readonly KnownDevice[], asking: string | undefined): DeviceListItem[] =>
  devices.map((d) => ({ ...d, ...(asking === d.id ? { here: true as const } : {}), removable: mayRemove(d.id) }));

export interface DeviceListener {
  changed(): void;
  added(device: KnownDevice): void;
}

const ofAccount = (d: AccountDevice): KnownDevice => ({ id: accountDeviceId(d.key), name: plainName(d.name), via: "account" });

export class DeviceDirectory {
  #accounts: () => readonly AccountDevice[] = () => [];
  readonly #listeners = new Set<DeviceListener>();
  #records: ReadonlySet<string> = new Set();
  #told = "";
  #unwatch: (() => void) | undefined;

  constructor(private readonly store: DeviceStore) {}

  list(): KnownDevice[] {
    return [...this.#accounts().map(ofAccount), ...this.#saved()];
  }

  remove(id: string): boolean {
    return this.store.remove(id);
  }

  followAccount(accounts: () => readonly AccountDevice[]): void {
    this.#accounts = accounts;
    this.#compare();
  }

  accountChanged(added: readonly AccountDevice[] = []): void {
    this.#compare();
    for (const device of added) for (const listener of this.#listeners) listener.added(ofAccount(device));
  }

  subscribe(listener: DeviceListener): () => void {
    if (!this.#listeners.size) {
      this.#records = new Set(this.#saved().map((d) => d.id));
      this.#told = JSON.stringify(this.list());
      this.#unwatch = this.store.onChange(() => this.#compare());
    }
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
      if (!this.#listeners.size) this.#unwatch?.();
    };
  }

  #saved(): KnownDevice[] {
    return this.store.list().filter((d) => !d.pending).map((d) => ({ id: d.id, name: plainName(d.label), via: d.kind === "site" ? "website" : "link", added: d.createdAt, ...(d.lastUsed ? { used: d.lastUsed } : {}) }));
  }

  #compare(): void {
    if (!this.#listeners.size) return;
    const now = JSON.stringify(this.list());
    if (now === this.#told) return;
    this.#told = now;
    const saved = this.#saved();
    const added = saved.filter((d) => !this.#records.has(d.id));
    this.#records = new Set(saved.map((d) => d.id));
    for (const listener of this.#listeners) listener.changed();
    for (const device of added) for (const listener of this.#listeners) listener.added(device);
  }
}
