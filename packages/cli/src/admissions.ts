import { MOST_ADMITTED, keyHashOf } from "@navvied/protocol";
import type { AccountDevice, ComputerEvent } from "./computer-events.ts";
import { accountDeviceId, accountKeyOf, isAccountDevice } from "./device-list.ts";
import type { Device, DeviceStore, Grant } from "./devices.ts";

export type Admitted =
  | { via: "account"; name: string; grant: Grant }
  | { via: "paired" | "invite"; record: Device; grant: Grant };

export const inviteOver = (record: Device, now: number): boolean => record.expires !== undefined && now > record.expires;

export class Admissions {
  #listed = new Map<string, string>();
  #seen: Map<string, string> | undefined;
  readonly #revocations = new Map<string, Set<() => void>>();
  readonly #hashes = new Map<string, Promise<string>>();
  #leftOut = 0;

  constructor(private readonly store: DeviceStore, private readonly now: () => number, private readonly leftOut: (count: number) => void = () => undefined) {}

  of(key: string): Admitted | undefined {
    const name = this.#listed.get(key);
    if (name !== undefined) return { via: "account", name, grant: this.#accountGrant(key) };
    const relay = this.#paired();
    const paired = relay.find((d) => d.publicKey === key && !d.pending);
    if (paired) return { via: "paired", record: paired, grant: this.store.grant(paired.id) };
    const invited = relay.find((d) => d.invite === key && !inviteOver(d, this.now()));
    return invited ? { via: "invite", record: invited, grant: this.store.grant(invited.id) } : undefined;
  }

  stands(id: string): boolean { return isAccountDevice(id) && this.#listed.has(accountKeyOf(id)); }

  whenRemoved(id: string, tell: () => void): () => void { return this.#accountGrant(accountKeyOf(id)).whenRevoked(tell); }

  accountDevices(): AccountDevice[] {
    return [...this.#listed].map(([key, name]) => ({ key, name }));
  }

  async allowList(): Promise<string[]> {
    const relay = this.#paired();
    const invites = relay.flatMap((d) => (d.invite && !inviteOver(d, this.now()) ? [d.invite] : []));
    const paired = relay.flatMap((d) => (d.publicKey && !d.pending ? [d.publicKey] : []));
    const hashes = await Promise.all([...invites, ...this.#listed.keys(), ...paired].map((key) => this.#hashOf(key)));
    const listed = [...new Set(hashes.filter(Boolean))];
    this.#sayLeftOut(Math.max(0, listed.length - MOST_ADMITTED));
    return listed.slice(0, MOST_ADMITTED);
  }

  apply(event: ComputerEvent): AccountDevice[] {
    if (event.t === "devices") return this.#replace(event.devices);
    if (event.t === "removed") { this.#listed.delete(event.key); this.#seen?.delete(event.key); this.#revoke(event.key); return []; }
    if (event.t === "signed-out") { this.endAccount(); return []; }
    if (event.t !== "added") return [];
    const isNew = this.#seen !== undefined && !this.#seen.has(event.key);
    this.#listed.set(event.key, event.name);
    this.#seen?.set(event.key, event.name);
    return isNew ? [{ key: event.key, name: event.name }] : [];
  }

  dropAccountList(): number {
    const keys = [...this.#listed.keys()];
    this.#listed.clear();
    for (const key of keys) this.#revoke(key);
    return keys.length;
  }

  endAccount(): void {
    const known = [...(this.#seen?.keys() ?? [])];
    this.#listed.clear();
    this.#seen = undefined;
    for (const key of known) this.#revoke(key);
  }

  #replace(devices: readonly AccountDevice[]): AccountDevice[] {
    const before = this.#seen;
    this.#listed = new Map(devices.map((d) => [d.key, d.name]));
    this.#seen = new Map(this.#listed);
    if (!before) return [];
    for (const key of before.keys()) if (!this.#listed.has(key)) this.#revoke(key);
    return devices.filter((d) => !before.has(d.key));
  }

  #sayLeftOut(count: number): void {
    if (count === this.#leftOut) return;
    this.#leftOut = count;
    if (count) this.leftOut(count);
  }

  #paired(): Device[] {
    return this.store.list().filter((d) => d.kind === "relay").sort((a, b) => b.createdAt - a.createdAt);
  }

  #hashOf(key: string): Promise<string> {
    let hash = this.#hashes.get(key);
    if (!hash) this.#hashes.set(key, (hash = keyHashOf(key).catch(() => "")));
    return hash;
  }

  #accountGrant(key: string): Grant {
    return {
      id: accountDeviceId(key),
      whenRevoked: (tell) => {
        const listeners = this.#revocations.get(key) ?? new Set();
        const listener = (): void => tell();
        this.#revocations.set(key, listeners.add(listener));
        return () => { listeners.delete(listener); if (!listeners.size && this.#revocations.get(key) === listeners) this.#revocations.delete(key); };
      },
    };
  }

  #revoke(key: string): void {
    const listeners = this.#revocations.get(key);
    this.#revocations.delete(key);
    for (const tell of [...(listeners ?? [])]) tell();
  }
}
