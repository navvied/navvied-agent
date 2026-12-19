import { ACCOUNT_UNHEARD_SAID, NOT_ALLOWED_CODE, NOT_ALLOWED_HERE, deviceCode, devicesLeftOutSaid, exportIdentity, inviteLink, isPublicKey, newIdentity, pairingSigned } from "@navvied/protocol";
import { randomBytes } from "node:crypto";
import type { A2aRelay } from "./a2a-relay.ts";
import { SignedOut } from "./account-client.ts";
import type { Account } from "./account.ts";
import { Admissions, inviteOver } from "./admissions.ts";
import type { Hub } from "./commands/hub.ts";
import { connectThisComputer } from "./computer.ts";
import { followComputer, type AccountDevice, type ComputerEvent } from "./computer-events.ts";
import { computerIdentity } from "./computer-identity.ts";
import type { Device, DeviceStore } from "./devices.ts";
import type { Decision } from "./pairing.ts";
import type { DeviceDirectory } from "./device-list.ts";
import { plainName } from "./plain-name.ts";
import { whyOf } from "./why.ts";
import { ALLOWED_WAIT_MS, Link, type Hello, type Peer, type SocketLike } from "./relay-link.ts";

export type { SocketLike } from "./relay-link.ts";

export interface RelayHostOptions {
  url: string;
  site: string;
  hub: Hub;
  store: DeviceStore;
  keyFile: string;
  ask(question: { id: string; origin: string; code: string }, withdrawn: AbortSignal): Promise<Decision>;
  now?: () => number;
  open?: (url: string) => SocketLike;
  pendingMs?: number;
  backoffMs?: [number, number];
  pingMs?: number;
  replaced?: () => void;
  a2a?: () => A2aRelay | undefined;
  send?: typeof fetch;
  newDevice?: (device: AccountDevice) => void;
  signedOut?: (account: Account) => void;
  devices?: DeviceDirectory;
  log?: (line: string) => void;
  allowedMs?: number;
  warned?: (kind: Warning, said: string) => void;
  unheardTimer?: Timer;
}

export interface Timer {
  set(fire: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

type Warning = "crowded" | "account-unheard";

const LINK_LASTS_MS = 10 * 60_000;
export const ACCOUNT_UNHEARD_MS = 60_000;
const RECONNECT_BACKOFF_MS: [number, number] = [1000, 30_000];
const PING_EVERY_MS = 25_000;
const REAL_TIMER: Timer = {
  set: (fire, ms) => {
    const handle = setTimeout(fire, ms);
    handle.unref?.();
    return handle;
  },
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};
const RECORD_ID_BYTES = 5;
export class RelayHost {
  readonly url: string;
  readonly store: DeviceStore;
  readonly hub: Hub;
  readonly backoff: [number, number];
  readonly pingMs: number;
  readonly allowedMs: number;
  readonly admissions: Admissions;
  readonly a2a: () => A2aRelay | undefined;
  #link: Link | undefined;
  #linking: Promise<void> = Promise.resolve();
  #account: Account | undefined;
  #following: { link: Link; stop: AbortController } | undefined;
  #stopped = false;
  readonly #watched = new Map<string, () => void>();
  readonly #expiries = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #asking = new Map<string, Promise<void>>();
  #unheard: unknown;
  readonly #questions = new Map<string, AbortController>();

  constructor(private readonly o: RelayHostOptions) {
    this.url = o.url;
    this.store = o.store;
    this.hub = o.hub;
    this.a2a = o.a2a ?? (() => undefined);
    this.backoff = o.backoffMs ?? RECONNECT_BACKOFF_MS;
    this.pingMs = o.pingMs ?? PING_EVERY_MS;
    this.allowedMs = o.allowedMs ?? ALLOWED_WAIT_MS;
    this.admissions = new Admissions(o.store, () => this.now(), (left) => this.#warn("crowded", devicesLeftOutSaid(left)));
    this.store.followAccount(this.admissions);
    o.devices?.followAccount(() => this.admissions.accountDevices());
  }

  now(): number { return (this.o.now ?? Date.now)(); }
  log(line: string): void { (this.o.log ?? ((said) => { process.stderr.write(`${said}\n`); }))(line); }
  open(url: string): SocketLike { return (this.o.open ?? ((u) => new WebSocket(u) as unknown as SocketLike))(url); }
  get joined(): boolean { return this.#account !== undefined; }
  get connected(): number { return this.#link?.ready ? 1 : 0; }
  accountDevices(): AccountDevice[] { return this.admissions.accountDevices().map((d) => ({ key: d.key, name: plainName(d.name) })); }

  async start(): Promise<void> {
    this.#stopped = false;
    for (const record of this.store.list()) if (record.kind === "relay") this.#watch(record);
    await this.#ensureLink();
  }

  async join(account: Account): Promise<void> {
    await connectThisComputer(this.o.send ?? fetch, account, this.o.keyFile);
    this.#account = account;
    await this.start();
    if (this.#link?.ready) { this.linkUp(this.#link); this.#link.a2aConnect(); }
  }

  leave(): void {
    if (!this.#account) return;
    this.#account = undefined;
    this.#stopFollowing();
    this.#forgetTheLimit();
    this.admissions.endAccount();
    this.o.devices?.accountChanged();
    this.a2aChanged();
    this.#refresh();
  }

  async pair(label: string): Promise<{ id: string; link: string; expiresInSeconds: number }> {
    this.#stopped = false;
    const invite = await newIdentity(true);
    const lasts = this.o.pendingMs ?? LINK_LASTS_MS;
    const record: Device = { id: randomBytes(RECORD_ID_BYTES).toString("hex"), kind: "relay", label, invite: invite.publicKey, createdAt: this.now(), pending: true, expires: this.now() + lasts };
    this.store.add(record);
    this.#watch(record);
    const identity = await computerIdentity(this.o.keyFile);
    await this.#ensureLink();
    await this.#link?.sayWhoIsAdmitted();
    return { id: record.id, link: inviteLink(this.o.site, identity.id, await exportIdentity(invite)), expiresInSeconds: Math.round(lasts / 1000) };
  }

  a2aChanged(): void {
    if (this.joined) this.#link?.a2aConnect();
    else if (this.#link) this.a2a()?.disconnected(this.#link.a2aSend);
  }

  forget(id: string): void {
    this.#release(id);
    this.store.remove(id);
    this.#refresh();
  }

  stop(): void {
    this.#stopped = true;
    this.#stopFollowing();
    this.#forgetTheLimit();
    this.#link?.stop();
    this.#link = undefined;
    for (const id of [...this.#watched.keys()]) this.#release(id);
  }

  replaced(): void {
    this.#stopFollowing();
    this.o.replaced?.();
  }

  linkUp(link: Link): void {
    const account = this.#account;
    if (!account || this.#following?.link === link) return;
    this.#stopFollowing();
    const stop = new AbortController();
    this.#following = { link, stop };
    void this.#follow(account, stop.signal).catch((error: unknown) => this.log(`navvied relay: following the account stopped: ${whyOf(error)}`));
  }

  linkDown(link: Link): void {
    if (this.#following?.link === link) this.#stopFollowing();
  }

  connectedAs(device: string): void {
    const admitted = this.admissions.of(device);
    if (admitted?.via !== "paired" || !admitted.record.invite) return;
    this.#dropInvite(admitted.record.id);
  }

  used(id: string): void {
    this.store.touch(id, this.now());
  }

  async pairThrough(link: Link, peerId: number, peer: Peer, record: Device, hello: Hello): Promise<boolean> {
    for (let other = this.#asking.get(record.id); other; other = this.#asking.get(record.id)) await other;
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#asking.set(record.id, promise);
    try { return await this.#claim(link, peerId, peer, record.id, hello); } finally { this.#asking.delete(record.id); resolve(); }
  }

  async #claim(link: Link, peerId: number, peer: Peer, id: string, hello: Hello): Promise<boolean> {
    const current = this.store.get(id);
    if (!current || !link.mayServe(peerId, peer)) return false;
    const key = await this.#keyThatSigned(hello, current.invite!);
    if (key && current.publicKey === key) return true;
    if (!key || current.publicKey !== undefined) { await this.#refuse(link, peerId, peer); return false; }
    return this.#allow(link, peerId, peer, current, key, hello);
  }

  async #keyThatSigned(hello: Hello, invite: string): Promise<string | undefined> {
    const { key, proof } = hello;
    if (typeof key !== "string" || typeof proof !== "string" || !await isPublicKey(key)) return undefined;
    const { id: computer } = await computerIdentity(this.o.keyFile);
    return await pairingSigned(key, proof, { computer, invite }) ? key : undefined;
  }

  async #allow(link: Link, peerId: number, peer: Peer, record: Device, key: string, hello: Hello): Promise<boolean> {
    const named = typeof hello.name === "string" ? plainName(hello.name) : "";
    const label = named || record.label;
    const withdrawn = new AbortController();
    this.#questions.set(record.id, withdrawn);
    const answer = await this.o.ask({ id: record.id, origin: `${label} (from another device)`, code: await deviceCode(key) }, withdrawn.signal).finally(() => this.#questions.delete(record.id));
    const unclaimed = this.store.get(record.id);
    if (!unclaimed) return false;
    if (unclaimed.publicKey !== undefined) {
      await this.#refuse(link, peerId, peer);
      return false;
    }
    if (answer === "no") {
      await this.#refuse(link, peerId, peer);
      this.forget(record.id);
      return false;
    }
    this.store.update(record.id, { publicKey: key, label, pending: undefined });
    if (answer === "once") this.store.keepForThisRunOnly(record.id);
    this.#refresh();
    return link.mayServe(peerId, peer) !== undefined;
  }

  #refuse(link: Link, peerId: number, peer: Peer): Promise<void> {
    return link.deliver(peerId, peer, JSON.stringify({ ev: "error", code: NOT_ALLOWED_CODE, msg: NOT_ALLOWED_HERE }));
  }

  #watch(record: Device): void {
    if (this.#watched.has(record.id)) return;
    this.#watched.set(record.id, () => undefined);
    const unwatch = this.store.whenRemoved(record.id, () => { this.#release(record.id); this.#refresh(); });
    if (this.#watched.has(record.id)) this.#watched.set(record.id, unwatch);
    if (record.expires === undefined) return;
    const timer = setTimeout(() => this.#expire(record.id), Math.max(0, record.expires - this.now()) + 1);
    timer.unref?.();
    this.#expiries.set(record.id, timer);
    if (inviteOver(record, this.now())) this.#expire(record.id);
  }

  #release(id: string): void {
    this.#questions.get(id)?.abort();
    const unwatch = this.#watched.get(id);
    this.#watched.delete(id);
    unwatch?.();
    clearTimeout(this.#expiries.get(id));
    this.#expiries.delete(id);
  }

  #expire(id: string): void {
    const record = this.store.get(id);
    if (!record?.invite) return;
    if (record.pending) this.forget(id);
    else this.#dropInvite(id);
  }

  #dropInvite(id: string): void {
    clearTimeout(this.#expiries.get(id));
    this.#expiries.delete(id);
    this.store.update(id, { invite: undefined, expires: undefined });
    this.#refresh();
  }

  #needed(): boolean {
    return !this.#stopped && (this.joined || this.store.list().some((d) => d.kind === "relay"));
  }

  #ensureLink(): Promise<void> {
    const connect = async (): Promise<void> => {
      if (this.#link || !this.#needed()) return;
      const identity = await computerIdentity(this.o.keyFile);
      if (this.#link || !this.#needed()) return;
      this.#link = new Link(this, identity);
      this.#link.connect();
    };
    this.#linking = this.#linking.then(connect, connect);
    return this.#linking;
  }

  #refresh(): void {
    const link = this.#link;
    if (!link) return;
    link.dropRefused();
    const told = link.sayWhoIsAdmitted();
    if (this.#needed()) return;
    this.#link = undefined;
    void told.then(() => link.stop());
  }

  #stopFollowing(): void {
    this.#following?.stop.abort();
    this.#following = undefined;
  }

  #heardTheAccount(): void {
    this.#forgetTheLimit();
    this.#unheard = (this.o.unheardTimer ?? REAL_TIMER).set(() => this.#giveUpTheList(), ACCOUNT_UNHEARD_MS);
  }

  #forgetTheLimit(): void {
    if (this.#unheard !== undefined) (this.o.unheardTimer ?? REAL_TIMER).clear(this.#unheard);
    this.#unheard = undefined;
  }

  #giveUpTheList(): void {
    if (!this.admissions.dropAccountList()) return;
    this.#refresh();
    this.o.devices?.accountChanged();
    this.#warn("account-unheard", ACCOUNT_UNHEARD_SAID);
  }

  #warn(kind: Warning, said: string): void {
    this.o.warned?.(kind, said);
  }

  #heard(event: ComputerEvent): void {
    const added = this.admissions.apply(event);
    this.#refresh();
    this.o.devices?.accountChanged(added);
    for (const device of added) this.o.newDevice?.({ key: device.key, name: plainName(device.name) });
  }

  async #follow(account: Account, stop: AbortSignal): Promise<void> {
    const send = this.o.send ?? fetch;
    let delay = this.backoff[0];
    while (!stop.aborted) {
      const end = await followComputer(send, account, stop, (event) => { if (event.t !== "signed-out") { delay = this.backoff[0]; this.#heard(event); } }, () => this.#heardTheAccount());
      if (stop.aborted) return;
      if (end === "signed-out" || (end === "not-connected" && await this.#connectAgain(account))) return this.#signOut(account);
      await new Promise<void>((done) => { const timer = setTimeout(done, delay); timer.unref?.(); stop.addEventListener("abort", () => { clearTimeout(timer); done(); }, { once: true }); });
      delay = Math.min(delay * 2, this.backoff[1]);
    }
  }

  async #connectAgain(account: Account): Promise<boolean> {
    try {
      await connectThisComputer(this.o.send ?? fetch, account, this.o.keyFile);
    } catch (error) {
      if (error instanceof SignedOut) return true;
      this.log(`navvied relay: this computer could not be connected to the account again: ${whyOf(error)}`);
    }
    return false;
  }

  #signOut(account: Account): void {
    this.leave();
    this.o.signedOut?.(account);
  }
}
