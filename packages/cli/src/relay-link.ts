import { Opener, Sealer, answerLink, computerIdOf, isHandshake, signRelayHello } from "@navvied/protocol";
import type { Admitted } from "./admissions.ts";
import { Batch } from "./relay-batch.ts";
import { whyOf } from "./why.ts";
import type { Attached } from "./commands/hub.ts";
import type { RelayHost } from "./relay-host.ts";
import type { ComputerIdentity } from "./computer-identity.ts";

export interface SocketLike {
  onopen: ((e: unknown) => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: ((e: unknown) => void) | null;
  onerror: ((e: unknown) => void) | null;
  send(text: string): void;
  close(): void;
  readonly readyState: number;
}

export interface Channel {
  device: string;
  sealer: Sealer;
  opener: Opener;
}

export interface Peer {
  channel: Channel | undefined;
  attached: Attached | undefined;
  queue: Promise<void>;
  outbox: Batch;
}

export interface Hello {
  navvied?: unknown;
  since?: unknown;
  instance?: unknown;
  open?: unknown;
  key?: unknown;
  proof?: unknown;
  name?: unknown;
}

const REPLACED = 4000;
export const DEAD_AFTER_PINGS = 2.5;
const OPEN = 1;
export const ALLOWED_WAIT_MS = 10_000;
export const PING_EVERY_MS = 25_000;

interface Told {
  list?: ReadonlySet<string>;
  answer?: (held: boolean) => void;
}

const causeOf = (event: unknown): string => {
  const message = (event as { message?: unknown } | undefined)?.message;
  return typeof message === "string" && message ? `: ${message}` : "";
};

export class Link {
  #socket: SocketLike | undefined;
  #peers = new Map<number, Peer>();
  #stopped = false;
  #timer: unknown;
  #ping: unknown;
  #delay: number;
  #lastSeen = 0;
  #wire: Told | undefined;
  #saying: Promise<void> = Promise.resolve();
  ready = false;
  readonly a2aSend = (frame: object): void => { if (this.ready && this.host.joined) this.#send(frame); };

  constructor(private readonly host: RelayHost, private readonly identity: ComputerIdentity) {
    this.#delay = host.backoff[0];
  }

  connect(): void {
    if (this.#stopped) return;
    const socket = this.host.open(this.host.url);
    this.#socket = socket;
    this.#wire = {};
    this.#lastSeen = this.host.now();
    socket.onopen = () => { if (socket === this.#socket) this.#pingLater(socket); };
    socket.onmessage = (e) => { if (socket !== this.#socket) return; this.#lastSeen = this.host.now(); this.#message(String(e.data)); };
    socket.onclose = (e) => this.#lost(socket, (e as { code?: number } | undefined)?.code);
    socket.onerror = (e) => this.host.log(`navvied relay: the connection to the relay reported an error${causeOf(e)}`);
  }

  sayWhoIsAdmitted(): Promise<void> {
    return this.#say(async () => {
      const wire = this.#wire;
      if (!wire?.list) return;
      const now = new Set(await this.host.admissions.allowList());
      if (wire !== this.#wire) return;
      const told = wire.list;
      const add = [...now].filter((key) => !told.has(key)), drop = [...told].filter((key) => !now.has(key));
      if (!add.length && !drop.length) return;
      if (await this.#relayHolds(wire, { t: "allow", ...(add.length ? { add } : {}), ...(drop.length ? { drop } : {}) })) wire.list = now;
    });
  }

  a2aConnect(): void {
    if (this.ready && this.host.joined) this.host.a2a()?.connected(this.a2aSend);
  }

  dropRefused(): void {
    for (const [id, peer] of [...this.#peers]) if (peer.channel && !this.host.admissions.of(peer.channel.device)) this.#drop(id, peer);
  }

  stop(): void {
    this.#stopped = true;
    this.host.clock.clear(this.#timer);
    this.#leave();
    void this.#saying.then(() => { try { this.#socket?.close(); } catch (error) { this.#failed("the connection could not be closed", error); } });
  }

  mayServe(id: number, peer: Peer): Admitted | undefined {
    if (this.#peers.get(id) !== peer || !peer.channel) return undefined;
    const admitted = this.host.admissions.of(peer.channel.device);
    if (!admitted) this.#drop(id, peer);
    return admitted;
  }

  async deliver(id: number, peer: Peer, value: string): Promise<void> {
    if (!peer.channel) return;
    const sealed = await peer.channel.sealer.seal(value);
    if (this.mayServe(id, peer)) this.#send({ t: "d", to: id, d: sealed });
  }

  #say(work: () => Promise<void>): Promise<void> {
    this.#saying = this.#saying.then(work).catch((error: unknown) => this.#failed("the list of devices could not be sent", error));
    return this.#saying;
  }

  #relayHolds(wire: Told, change: object): Promise<boolean> {
    return new Promise((done) => {
      const limit = this.host.clock.set(() => this.#connectAgainWithAll("the relay did not confirm a change to the list of devices in time"), this.host.allowedMs);
      wire.answer = (held) => {
        this.host.clock.clear(limit);
        wire.answer = undefined;
        done(held);
      };
      this.#send(change);
    });
  }

  #answered(held: boolean): void {
    this.#wire?.answer?.(held);
  }

  #connectAgainWithAll(why: string): void {
    this.host.log(`navvied relay: ${why}; connecting again to send the whole list`);
    if (this.#socket) this.#lost(this.#socket);
  }

  #failed(what: string, error: unknown): void {
    this.host.log(`navvied relay: ${what}: ${whyOf(error)}`);
  }

  #refused(code: string): void {
    if (code !== "bad-allow") { this.host.log(`navvied relay: the relay answered with an error: ${code}`); return; }
    this.#connectAgainWithAll("the relay refused a change to the list of devices");
  }

  #drop(id: number, peer: Peer): void {
    this.#peers.delete(id);
    peer.outbox.drop();
    peer.attached?.detach();
  }

  #leave(): void {
    this.#answered(false);
    this.#wire = undefined;
    this.host.clock.clear(this.#ping);
    this.#ping = undefined;
    this.ready = false;
    this.host.a2a()?.disconnected(this.a2aSend);
    for (const [id, peer] of [...this.#peers]) this.#drop(id, peer);
    this.host.linkDown(this);
  }

  #lost(socket: SocketLike, code?: number): void {
    if (socket !== this.#socket || this.#stopped) return;
    this.#socket = undefined;
    this.#leave();
    try { socket.close(); } catch (error) { this.#failed("the connection could not be closed", error); }
    if (code === REPLACED) { this.#stopped = true; this.host.replaced(); return; }
    this.#retry();
  }

  #retry(): void {
    this.host.clock.clear(this.#timer);
    this.#timer = this.host.clock.set(() => this.connect(), this.#delay);
    this.#delay = Math.min(this.#delay * 2, this.host.backoff[1]);
  }

  #pingLater(socket: SocketLike): void {
    this.#ping = this.host.clock.set(() => this.#pingNow(socket), this.host.pingMs);
  }

  #pingNow(socket: SocketLike): void {
    if (socket !== this.#socket) return;
    if (this.host.now() - this.#lastSeen > this.host.pingMs * DEAD_AFTER_PINGS) { this.#lost(socket); return; }
    this.dropRefused();
    this.#send({ t: "ping" });
    this.#pingLater(socket);
  }

  #send(value: object): void {
    if (this.#socket?.readyState !== OPEN) { this.host.log("navvied relay: a frame was dropped: the connection is not open"); return; }
    this.#socket.send(JSON.stringify(value));
  }

  #greet(nonce: string): void {
    const wire = this.#wire;
    void this.#say(async () => {
      const channel = this.identity.id;
      const [signature, allow] = await Promise.all([signRelayHello(this.identity, { nonce, role: "engine", channel }), this.host.admissions.allowList()]);
      if (!wire || wire !== this.#wire) return;
      this.#send({ t: "hello", role: "engine", c: channel, k: this.identity.publicKey, s: signature, allow });
      wire.list = new Set(allow);
    });
  }

  #message(text: string): void {
    let msg: { t?: unknown; n?: unknown; id?: unknown; up?: unknown; from?: unknown; d?: unknown; code?: unknown };
    try { msg = JSON.parse(text); } catch { this.host.log("navvied relay: the relay sent something that is not a message"); return; }
    if (msg.t === "challenge" && typeof msg.n === "string") { this.#greet(msg.n); return; }
    if (msg.t === "allowed") { this.#answered(true); return; }
    if (msg.t === "error" && typeof msg.code === "string") { this.#refused(msg.code); return; }
    if (msg.t === "pong") { if (this.ready) this.#delay = this.host.backoff[0]; return; }
    if (msg.t === "ready") {
      this.ready = true;
      void this.host.hub.refreshModels();
      this.a2aConnect();
      this.host.linkUp(this);
      return;
    }
    if (typeof msg.t === "string" && msg.t.startsWith("a2a.")) { if (this.host.joined) this.host.a2a()?.message(msg as Record<string, unknown>); return; }
    if (msg.t === "peer" && typeof msg.id === "number") {
      const known = this.#peers.get(msg.id);
      if (known) this.#drop(msg.id, known);
      if (msg.up === true) this.#peerUp(msg.id);
      return;
    }
    if (msg.t === "d" && typeof msg.from === "number" && typeof msg.d === "string") {
      const id = msg.from, sealed = msg.d, peer = this.#peers.get(id);
      if (peer) peer.queue = peer.queue.then(() => this.#receive(id, peer, sealed)).catch((error: unknown) => this.#failed("a device's connection failed", error));
    }
  }

  #peerUp(id: number): void {
    const peer: Peer = { channel: undefined, attached: undefined, queue: Promise.resolve(), outbox: new Batch((text) => this.#queued(id, peer, text)) };
    this.#peers.set(id, peer);
  }

  #queued(id: number, peer: Peer, text: string): Promise<void> {
    peer.queue = peer.queue.then(() => this.deliver(id, peer, text)).catch((error: unknown) => this.#failed("an event could not be sent to a device", error));
    return peer.queue;
  }

  async #handshake(id: number, peer: Peer, frame: string): Promise<void> {
    const answer = await answerLink(this.identity, frame, (device) => this.host.admissions.of(device) !== undefined);
    if (this.#peers.get(id) !== peer) return;
    peer.channel = { device: answer.device, sealer: new Sealer(answer.link, "engine"), opener: new Opener(answer.link, "client") };
    this.#send({ t: "d", to: id, d: answer.frame });
    this.host.connectedAs(answer.device);
  }

  async #receive(id: number, peer: Peer, frame: string): Promise<void> {
    if (!peer.channel) return isHandshake(frame) ? this.#handshake(id, peer, frame) : undefined;
    const text = await peer.channel.opener.open(frame);
    const admitted = this.mayServe(id, peer);
    if (!admitted) return;
    if (peer.attached) { peer.attached.command(text); return; }
    const hello = JSON.parse(text) as Hello;
    if (hello.navvied !== "hello") return;
    if (admitted.via === "invite" && !await this.host.pairThrough(this, id, peer, admitted.record, hello)) return;
    if (admitted.via !== "account") this.host.used(admitted.record.id);
    await this.deliver(id, peer, JSON.stringify({ ev: "alive" }));
    const computer = peer.channel ? await computerIdOf(peer.channel.device) : "";
    const still = this.mayServe(id, peer);
    if (!still) return;
    const since = typeof hello.since === "number" && hello.since > 0 ? hello.since : 0;
    peer.attached = this.host.hub.attach({ leaves: true, grant: still.grant, ...(still.via === "account" ? { computer } : {}), send: (line) => peer.outbox.add(line) }, since, typeof hello.instance === "string" ? hello.instance : undefined, typeof hello.open === "string" ? hello.open : undefined);
    this.#whenRevoked(id, peer, still);
  }

  #whenRevoked(id: number, peer: Peer, admitted: Admitted): void {
    const attached = peer.attached!;
    const unwatch = admitted.grant.whenRevoked(() => { if (this.#peers.get(id) === peer) this.#drop(id, peer); });
    const leave = admitted.via === "account" ? undefined : this.host.store.visit(admitted.record.id);
    peer.attached = { command: attached.command, detach: () => { unwatch(); attached.detach(); leave?.(); } };
  }
}
