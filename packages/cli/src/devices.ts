import { NotSaved, OriginBook, STATE_WORDS, lockedChange, processStart, writeAtomically, type OriginList } from "@navvied/engine";
import { mkdirSync, readFileSync, statSync, watch, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";
import { isAccountDevice } from "./device-list.ts";

export interface Device {
  id: string;
  kind: "site" | "relay";
  label: string;
  origin?: string;
  keyHash?: string;
  publicKey?: string;
  invite?: string;
  createdAt: number;
  lastUsed?: number;
  pending?: boolean;
  expires?: number;
  holder?: Holder;
}

export interface Holder { pid: number; start: string }

const valid = (d: unknown): d is Device => {
  const x = d as Device & { secret?: unknown };
  if (typeof x !== "object" || x === null || typeof x.id !== "string" || typeof x.label !== "string" || typeof x.createdAt !== "number") return false;
  return x.kind === "site" || (x.kind === "relay" && x.secret === undefined && (typeof x.publicKey === "string" || typeof x.invite === "string"));
};

const writtenAs = (devices: readonly Device[]): string => `${JSON.stringify({ devices }, null, 2)}\n`;

export type DeviceState = "allowed" | "removed" | "unknown";

export interface Grant {
  id: string;
  whenRevoked(tell: () => void): () => void;
}

const startOf = (pid: number): string => processStart(pid) ?? "";

let mine: Holder | undefined;
const thisProgram = (): Holder => (mine ??= { pid: process.pid, start: startOf(process.pid) });

const running = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as { code?: string }).code === "EPERM"; }
};

const warn = (what: string, error: unknown): void => { process.emitWarning(`${what}: ${error instanceof Error ? error.message : String(error)}`); };

const carriedThrough = (tell: () => void): void => {
  try { tell(); } catch (error) { warn("a change of the device list could not be carried all the way through", error); }
};

const missing = (error: unknown): boolean => (error as { code?: string }).code === "ENOENT";

export class DeviceStore {
  #devices: readonly Device[] = [];
  #stamp: string | undefined;
  #warned: string | undefined;
  readonly #awaited = new Map<string, Set<() => void>>();
  #watcher: FSWatcher | undefined;
  readonly #proven = new Map<number, string>();
  readonly #visits = new Map<string, number>();
  #account: OriginList | undefined;
  readonly originBook = new OriginBook({
    stands: (id) => (isAccountDevice(id) ? this.#account?.stands(id) === true : this.stateOf(id) === "allowed"),
    whenRemoved: (id, tell) => (isAccountDevice(id) && this.#account ? this.#account.whenRemoved(id, tell) : this.whenRemoved(id, tell)),
  });
  readonly #changeListeners = new Set<() => void>();

  constructor(private readonly path: string, private readonly watchFolder: typeof watch = watch) {}

  followAccount(list: OriginList): void { this.#account = list; }

  list(): readonly Device[] { return this.#standing(this.#known() ?? []); }

  get(id: string): Device | undefined { return this.list().find((d) => d.id === id); }

  byKeyHash(hash: string): Device | undefined { return this.list().find((d) => d.keyHash === hash); }

  stateOf(id: string): DeviceState {
    const known = this.#known();
    if (!known) return "unknown";
    return this.#standing(known).some((d) => d.id === id) ? "allowed" : "removed";
  }

  holdForThisRun(device: Device): void {
    this.#change((devices) => [...devices.filter((d) => d.id !== device.id), { ...device, holder: thisProgram() }]);
  }

  keepForThisRunOnly(id: string): void {
    this.#change((devices) => (devices.some((d) => d.id === id) ? devices.map((d) => (d.id === id ? { ...changed(d, { pending: undefined, expires: undefined }), holder: thisProgram() } : d)) : undefined));
  }

  visit(id: string): () => void {
    this.#visits.set(id, (this.#visits.get(id) ?? 0) + 1);
    let over = false;
    return () => {
      if (over) return;
      over = true;
      const left = (this.#visits.get(id) ?? 1) - 1;
      if (left) { this.#visits.set(id, left); return; }
      this.#visits.delete(id);
      if (this.get(id)?.holder) this.#endOnce(id);
    };
  }

  #endOnce(id: string): void {
    try { this.remove(id); } catch (error) { warn("a device allowed for one visit could not be removed", error); }
  }

  #standing(devices: readonly Device[]): readonly Device[] {
    return devices.filter((d) => !d.holder || this.#alive(d.holder));
  }

  #alive({ pid, start }: Holder): boolean {
    if (pid === process.pid) return start === thisProgram().start;
    if (!running(pid)) return false;
    if (this.#proven.get(pid) === start) return true;
    if (startOf(pid) !== start) return false;
    this.#proven.set(pid, start);
    return true;
  }

  whenRemoved(id: string, tell: () => void): () => void {
    const listeners = this.#awaited.get(id) ?? new Set();
    const listener = (): void => tell();
    this.#awaited.set(id, listeners.add(listener));
    this.#watch();
    const known = this.#known();
    if (known) this.#announceRemovals(known);
    return () => {
      listeners.delete(listener);
      if (!listeners.size && this.#awaited.get(id) === listeners) this.#awaited.delete(id);
      this.#unwatchWhenIdle();
    };
  }

  onChange(listener: () => void): () => void {
    this.#changeListeners.add(listener);
    this.#watch();
    return () => {
      this.#changeListeners.delete(listener);
      this.#unwatchWhenIdle();
    };
  }

  grant(id: string): Grant {
    return { id, whenRevoked: (tell) => this.whenRemoved(id, tell) };
  }

  add(device: Device): void {
    this.#change((devices) => [...devices, device]);
  }

  remove(id: string): boolean {
    if (this.stateOf(id) === "removed") return false;
    return this.#change((devices) => (devices.some((d) => d.id === id) ? devices.filter((d) => d.id !== id) : undefined));
  }

  update(id: string, change: Partial<Device>): void {
    this.#change((devices) => (devices.some((d) => d.id === id) ? devices.map((d) => (d.id === id ? changed(d, change) : d)) : undefined));
  }

  touch(id: string, at: number): void {
    try { this.update(id, { lastUsed: at }); } catch (error) { warn("when a device was last used could not be written", error); }
  }

  eraseSharedSecrets(): void {
    if (!this.#holdsSharedSecrets()) return;
    try { this.#change((devices) => devices); } catch (error) { warn("shared secrets of an earlier version could not be erased from the device list", error); }
  }

  #holdsSharedSecrets(): boolean {
    try { return /"secret"\s*:/.test(readFileSync(this.path, "utf8")); } catch (error) {
      if (!missing(error)) warn("the device list could not be read to look for shared secrets of an earlier version", error);
      return false;
    }
  }

  #known(): readonly Device[] | undefined {
    let stamp: string;
    try { const file = statSync(this.path, { bigint: true }); stamp = `${file.ino}:${file.mtimeNs}:${file.size}`; } catch (error) { if (!missing(error)) return undefined; stamp = ""; }
    if (stamp === this.#stamp) return this.#devices;
    const read = this.#read();
    if (!read && stamp !== "" && stamp !== this.#warned) { this.#warned = stamp; process.emitWarning(`${STATE_WORDS.damaged(basename(this.path))} (${this.path})`); }
    this.#stamp = read ? stamp : undefined;
    this.#devices = read ?? [];
    if (read) {
      this.#announceRemovals(read);
      for (const listener of [...this.#changeListeners]) carriedThrough(listener);
    }
    return read;
  }

  #read(): Device[] | undefined {
    try {
      const raw = JSON.parse(readFileSync(this.path, "utf8")) as { devices?: unknown };
      return Array.isArray(raw.devices) ? raw.devices.filter(valid) : undefined;
    } catch (error) { return missing(error) ? [] : undefined; }
  }

  #change(change: (devices: readonly Device[]) => readonly Device[] | undefined): boolean {
    const written = lockedChange(this.path, () => {
      const current = this.#read();
      if (!current) throw new NotSaved(this.path, STATE_WORDS.damaged(basename(this.path)));
      const next = change(this.#standing(current));
      if (next) writeAtomically(this.path, writtenAs(next));
      return next !== undefined;
    });
    if (written) this.#known();
    return written;
  }

  #watch(): void {
    if (this.#watcher) return;
    try {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
      this.#watcher = this.watchFolder(dirname(this.path), { persistent: false }, () => { this.#known(); });
      this.#watcher.on("error", (error) => this.#watchingLost(error));
    } catch (error) { this.#watchingLost(error); }
  }

  #watchingLost(error: unknown): void {
    warn("a removal made by another program is now noticed only at the next use, because the device list cannot be watched", error);
    this.#unwatch();
  }

  #unwatch(): void {
    this.#watcher?.close();
    this.#watcher = undefined;
  }

  #unwatchWhenIdle(): void {
    if (!this.#awaited.size && !this.#changeListeners.size) this.#unwatch();
  }

  #announceRemovals(known: readonly Device[]): void {
    if (!this.#awaited.size) return;
    const present = this.#standing(known);
    const gone = [...this.#awaited].filter(([id]) => !present.some((d) => d.id === id));
    for (const [id] of gone) this.#awaited.delete(id);
    this.#unwatchWhenIdle();
    for (const [, listeners] of gone) for (const tell of [...listeners]) carriedThrough(tell);
  }
}

const changed = (device: Device, change: Partial<Device>): Device =>
  Object.fromEntries(Object.entries({ ...device, ...change }).filter(([, value]) => value !== undefined)) as unknown as Device;
