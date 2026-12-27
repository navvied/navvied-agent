import { signRelayHello, type Identity } from "./device-key.ts";
import { MOST_WATCHED } from "./secure-channel.ts";

export interface WireSocket {
  send(data: string): void;
  close(): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export interface BeatTimers { every(fn: () => void, ms: number): unknown; stop(handle: unknown): void }
export interface RetryTimers { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void }
export interface Beat { heard(): void; stop(): void }
export type Failed = (what: string, error: unknown) => void;

export const PING_EVERY = 25_000;
export const RELAY_BACKOFF: readonly number[] = [1000, 2000, 4000, 8000, 16000, 30000];
const DEAD_AFTER_TICKS = 1;
const LONGEST_BUILD = 64;

export const beatTimers: BeatTimers = { every: (fn, ms) => setInterval(fn, ms), stop: (h) => clearInterval(h as ReturnType<typeof setInterval>) };
const realTimers: RetryTimers & BeatTimers = { ...beatTimers, set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

export const backoffWait = (steps: readonly number[], attempt: number): number => steps[Math.min(attempt, steps.length - 1)] ?? 1000;

export function heartbeat(wire: WireSocket, gone: () => void, timers: BeatTimers = beatTimers, every: number = PING_EVERY, failed?: Failed): Beat {
  let heard = true, missed = 0;
  const beat = timers.every(() => {
    if (!heard) {
      if (++missed >= DEAD_AFTER_TICKS) {
        timers.stop(beat);
        wire.close();
        gone();
        return;
      }
    } else missed = 0;
    heard = false;
    try { wire.send(JSON.stringify({ t: "ping" })); } catch (error) { failed?.("a ping could not be sent", error); }
  }, every);
  return { heard: () => { heard = true; }, stop: () => timers.stop(beat) };
}

const isBuild = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= LONGEST_BUILD;

export interface PresenceOptions {
  url: string | (() => string);
  sockets: (url: string) => WireSocket;
  device: () => Promise<Identity>;
  changed: (on: ReadonlyMap<string, boolean>) => void;
  page?: (build: string) => void;
  idle?: boolean;
  timers?: RetryTimers & BeatTimers;
  backoff?: readonly number[];
  failed?: Failed;
}

interface Link { wire: WireSocket; beat?: Beat }

export class Presence {
  #o: PresenceOptions;
  #timers: RetryTimers & BeatTimers;
  #list: string[] = [];
  #asked: string | undefined;
  #link: Link | undefined;
  #retry: unknown;
  #attempt = 0;
  #on = new Map<string, boolean>();

  constructor(o: PresenceOptions) {
    this.#o = o;
    this.#timers = o.timers ?? realTimers;
  }

  watch(computers: readonly string[]): void {
    const list = computers.slice(0, MOST_WATCHED);
    const asked = JSON.stringify(list);
    if (asked === this.#asked) return;
    this.#asked = asked;
    this.#list = list;
    this.#attempt = 0;
    this.#leave();
    this.#forget();
    if (list.length || this.#o.idle) this.#open();
  }

  stop(): void {
    this.#asked = undefined;
    this.#list = [];
    this.#leave();
  }

  #open(): void {
    const watched = this.#list;
    const link: Link = { wire: this.#o.sockets(typeof this.#o.url === "string" ? this.#o.url : this.#o.url()) };
    this.#link = link;
    const lost = (): void => {
      if (this.#link !== link) return;
      this.#leave();
      this.#forget();
      this.#retry = this.#timers.set(() => { this.#retry = undefined; this.#open(); }, backoffWait(this.#o.backoff ?? RELAY_BACKOFF, this.#attempt++));
    };
    link.wire.onopen = () => {
      link.beat = heartbeat(link.wire, lost, this.#timers, PING_EVERY, this.#o.failed);
    };
    link.wire.onmessage = (m) => {
      if (this.#link !== link || typeof m.data !== "string") return;
      link.beat?.heard();
      let f: { t?: string; c?: string; n?: unknown; up?: unknown; build?: unknown };
      try { f = JSON.parse(m.data); } catch { return; }
      if (f.t === "error") { link.wire.close(); return; }
      if (f.t === "challenge" && typeof f.n === "string") { void this.#hello(link, f.n, watched).catch(() => { link.wire.close(); lost(); }); return; }
      if (f.t === "page" && isBuild(f.build)) { this.#attempt = 0; this.#o.page?.(f.build); return; }
      const id = f.t === "presence" ? watched.find((w) => w === f.c) : undefined;
      if (id === undefined || typeof f.up !== "boolean") return;
      this.#attempt = 0;
      if (this.#on.get(id) === f.up) return;
      this.#on.set(id, f.up);
      this.#o.changed(this.#on);
    };
    link.wire.onerror = () => {};
    link.wire.onclose = lost;
  }

  async #hello(link: Link, nonce: string, watch: readonly string[]): Promise<void> {
    const identity = await this.#o.device();
    const s = await signRelayHello(identity, { nonce, role: "watcher", channel: "" });
    if (this.#link === link) link.wire.send(JSON.stringify({ t: "hello", role: "watcher", k: identity.publicKey, s, watch }));
  }

  #leave(): void {
    if (this.#retry !== undefined) this.#timers.clear(this.#retry);
    this.#retry = undefined;
    const link = this.#link;
    this.#link = undefined;
    link?.beat?.stop();
    try { link?.wire.close(); } catch { return; }
  }

  #forget(): void {
    if (!this.#on.size) return;
    this.#on = new Map();
    this.#o.changed(this.#on);
  }
}
