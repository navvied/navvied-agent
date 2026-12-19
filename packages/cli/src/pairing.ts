import { createHash, randomBytes, randomInt } from "node:crypto";
import type { Device, DeviceState, DeviceStore, Grant } from "./devices.ts";

export type Decision = "once" | "always" | "no";
type PairState = "waiting" | "allowed" | "denied" | "expired";

export type PairLine = { state: "waiting"; expiresIn: number } | { state: "allowed"; key?: string } | { state: "denied" } | { state: "expired" };

export interface PairWatcher {
  write(line: PairLine): boolean;
  close(): void;
}

export type PairFollow = (watcher: PairWatcher) => () => void;

export interface Pairing {
  request(origin: string | null): { ok: true; id: string; code: string; expiresIn: number } | { ok: false; status: 403 | 429 };
  follow(id: string, origin: string | null): PairFollow | undefined;
  withdraw(id: string, origin: string | null): boolean;
  accepts(key: string): boolean;
  admission(key: string): Admission;
}

export interface Admission {
  state(): DeviceState;
  grant?: Grant;
}

export interface PairingOptions {
  store: DeviceStore;
  allowed: ReadonlySet<string>;
  ask(question: { origin: string; code: string }, withdrawn: AbortSignal): Promise<Decision>;
  now?: () => number;
  waitMs?: number;
}

interface Request {
  origin: string;
  expires: number;
  state: PairState;
  uncollected?: { key: string };
  handed?: string;
  withdrawn: AbortController;
  watcher?: PairWatcher | undefined;
}

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const PAIR_WAIT_MS = 120_000;
export const KEY_CONFIRM_MS = 60_000;
const PER_ORIGIN = 5;
const WINDOW_MS = 60_000;
const REMEMBERED_REQUESTS = 64;

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

export function newCode(): string {
  const pick = (): string => ALPHABET[randomInt(ALPHABET.length)]!;
  return `${Array.from({ length: 4 }, pick).join("")}-${Array.from({ length: 4 }, pick).join("")}`;
}

export function createPairing(options: PairingOptions): Pairing {
  const now = options.now ?? Date.now;
  const waitMs = options.waitMs ?? PAIR_WAIT_MS;
  const requests = new Map<string, Request>();
  const unconfirmed = new Map<string, { until: number; device: Device; lasting: boolean }>();
  const recent = new Map<string, number[]>();
  let asking: Request | undefined;

  const tooMany = (origin: string): boolean => {
    const at = now();
    const times = (recent.get(origin) ?? []).filter((t) => at - t < WINDOW_MS);
    times.push(at);
    recent.set(origin, times);
    return times.length > PER_ORIGIN;
  };

  const answer = (request: Request, watcher: PairWatcher): void => {
    const { state, uncollected } = request;
    if (state !== "allowed") watcher.write({ state } as PairLine);
    else if (watcher.write(uncollected ? { state, key: uncollected.key } : { state }) && uncollected) {
      delete request.uncollected;
      awaitFirstUse(uncollected.key);
    }
    watcher.close();
  };

  const awaitFirstUse = (key: string): void => {
    const waiting = unconfirmed.get(sha256(key));
    if (waiting) waiting.until = now() + KEY_CONFIRM_MS;
  };

  const confirm = (hash: string): boolean => {
    const waiting = unconfirmed.get(hash);
    if (!waiting) return false;
    if (now() > waiting.until) {
      unconfirmed.delete(hash);
      return false;
    }
    if (waiting.lasting) options.store.add(waiting.device);
    else options.store.holdForThisRun(waiting.device);
    unconfirmed.delete(hash);
    return true;
  };

  const firstUse = (hash: string): void => {
    try { confirm(hash); } catch (error) { process.emitWarning(`a website's new key could not be kept: ${error instanceof Error ? error.message : String(error)}`); }
  };

  const discard = (request: Request): void => {
    if (request.handed) unconfirmed.delete(request.handed);
    delete request.uncollected;
  };

  const settle = (request: Request, state: PairState): void => {
    request.state = state;
    const { watcher } = request;
    request.watcher = undefined;
    if (watcher) answer(request, watcher);
  };

  const expire = (request: Request): void => {
    if (request.state === "waiting") return settle(request, "expired");
    if (!request.uncollected) return;
    discard(request);
    request.state = "expired";
  };

  const grant = (origin: string, decision: "once" | "always"): { key: string } => {
    for (const [hash, waiting] of unconfirmed) if (now() > waiting.until) unconfirmed.delete(hash);
    const key = randomBytes(32).toString("base64url");
    const keyHash = sha256(key);
    const device: Device = { id: randomBytes(6).toString("hex"), kind: "site", label: origin, origin, keyHash, createdAt: now() };
    unconfirmed.set(keyHash, { until: Number.POSITIVE_INFINITY, device, lasting: decision === "always" });
    return { key };
  };

  return {
    request(origin) {
      if (!origin || !options.allowed.has(origin)) return { ok: false, status: 403 };
      if (tooMany(origin) || asking) return { ok: false, status: 429 };
      const id = randomBytes(12).toString("base64url");
      const code = newCode();
      const request: Request = { origin, expires: now() + waitMs, state: "waiting", withdrawn: new AbortController() };
      requests.set(id, request);
      if (requests.size > REMEMBERED_REQUESTS) requests.delete(requests.keys().next().value!);
      asking = request;
      const timer = setTimeout(() => expire(request), waitMs);
      timer.unref?.();
      void options.ask({ origin, code }, request.withdrawn.signal).then((decision) => {
        if (request.state !== "waiting") return;
        if (decision === "no") return settle(request, "denied");
        request.uncollected = grant(origin, decision);
        request.handed = sha256(request.uncollected.key);
        settle(request, "allowed");
      }).catch(() => { if (request.state === "waiting") settle(request, "denied"); }).finally(() => { if (asking === request) asking = undefined; });
      return { ok: true, id, code, expiresIn: Math.round(waitMs / 1000) };
    },
    follow(id, origin) {
      const request = requests.get(id);
      if (!request || request.origin !== origin) return undefined;
      return (watcher) => {
        if (request.state !== "waiting") {
          answer(request, watcher);
          return () => {};
        }
        request.watcher?.close();
        request.watcher = watcher;
        watcher.write({ state: "waiting", expiresIn: Math.max(0, Math.ceil((request.expires - now()) / 1000)) });
        return () => { if (request.watcher === watcher) request.watcher = undefined; };
      };
    },
    withdraw(id, origin) {
      const request = requests.get(id);
      if (!request || request.origin !== origin) return false;
      if (asking === request) asking = undefined;
      discard(request);
      if (request.state === "waiting") {
        request.withdrawn.abort();
        settle(request, "expired");
      }
      return true;
    },
    admission(key) {
      const hash = sha256(key);
      firstUse(hash);
      const device = options.store.byKeyHash(hash);
      if (!device) return { state: () => "removed" };
      return { state: () => options.store.stateOf(device.id), grant: options.store.grant(device.id) };
    },
    accepts(key) {
      const hash = sha256(key);
      firstUse(hash);
      const device = options.store.byKeyHash(hash);
      if (!device) return false;
      if (!device.lastUsed || now() - device.lastUsed > 60_000) options.store.touch(device.id, now());
      return true;
    },
  };
}
