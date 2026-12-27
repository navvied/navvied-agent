import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { applyShared, lockedChange, parseRecords, recordHash, recordText, sharedRecords, writeAtomically, type MemoryRecord } from "@navvied/engine";
import { agreementKeySigned, computerIdOf, deviceCode, fromBase64Url, importAgreementKey, keysOfEpoch, newAgreementKey, newestEpoch, oldestEpoch, openRecordIn, openRing, ringAfter, ringWith, ringsMerged, sealRecord, sealRing, signAgreementKey, writingKey, type AgreementKey, type Envelope, type Identity, type KeyRing, type MemoryAsk } from "@navvied/protocol";

export const KEY_FILE = "memory-key.json";
export const AGREEMENT_FILE = "memory-agreement.json";
export const SYNC_FILE = "memory-sync.json";
export const PINS_FILE = "memory-computers.json";
export const ACCOUNTS_FOLDER = "account-memory";
export const OWNERS_FILE = "memory-owners.json";
const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const FIRST_EPOCH = 1;
export const UNLOCK_CODE_CHANGED = "Codes did not match. Nothing was unlocked.";
export const STILL_HELD = "Another of your computers still holds the key of your shared notes.";
const SIGN_IN_FIRST = "Sign in to keep memory across your computers.";
const NOT_HELD = "This computer does not hold the key of the account's notes yet.";
const CALL_MS = 20_000;
const MOST_TRIES = 2;
export const identityChangedSaid = (name: string): string => `${name} now shows another key than the one first seen for it, so the key of your notes is not given to it`;
export const ringSkippedSaid = "a key for your notes came from a computer that is not trusted here, so it was not used";
export const notesSkippedSaid = (n: number): string => `${n} ${n === 1 ? "note was" : "notes were"} sealed with a key this computer does not hold yet`;

export interface MemoryAccount { server: string; token: string }
export type AccountMemoryState = { state: "waiting" } | { state: "lost" } | { state: "paused" } | { state: "on"; records: number; cloud: MemoryAsk[] };
type Standing = "waiting" | "lost" | "paused" | "on";

interface Agreement { computer: string; name: string; identity: string; agreement: string; sig: string; epoch: number }
interface Keys { computer: string; epoch: number; rotate: boolean; held: boolean; agreements: Agreement[]; ring?: Envelope }
interface Sealed { id: string; version: number; seq: number; epoch: number; sealed: string; deleted: boolean }
interface Synced { seq: number; versions: Record<string, number>; hashes: Record<string, string>; waiting?: string[] }
interface Held { ring?: KeyRing; key?: string }
interface Context { keys: Keys; user: string; me: Identity; agree: AgreementKey; trusted: Agreement[] }

export interface AccountMemoryDeps {
  send: typeof fetch;
  account: () => MemoryAccount | undefined;
  identity: () => Promise<Identity>;
  file: string;
  folder: string;
  changed: () => void;
  noted: (line: string) => void;
}

const GONE = "gone", LOST = "lost", UNREADABLE = "unreadable";
type Unread = typeof GONE | typeof LOST | typeof UNREADABLE;
const empty = (): Synced => ({ seq: 0, versions: {}, hashes: {} });

export class AccountMemory {
  #running: Promise<void> = Promise.resolve();
  #user: { token: string; id: string } | undefined;
  #standing: Standing = "waiting";
  #syncing: Promise<void> | undefined;
  #again = false;
  #at: string | undefined;

  constructor(private readonly d: AccountMemoryDeps) {}

  #path(name: string): string {
    if (!this.#at) throw new Error(SIGN_IN_FIRST);
    return join(this.#at, name);
  }
  #read<T>(name: string): T | undefined { try { return existsSync(this.#path(name)) ? JSON.parse(readFileSync(this.#path(name), "utf8")) as T : undefined; } catch { return undefined; } }
  #write(name: string, value: unknown): void { const p = this.#path(name); lockedChange(p, () => writeAtomically(p, JSON.stringify(value), { mode: 0o600 })); }
  #synced(): Synced { return this.#read<Synced>(SYNC_FILE) ?? empty(); }
  #held(): Held { return this.#read<Held>(KEY_FILE) ?? {}; }
  #ring(): KeyRing | undefined { const ring = this.#held().ring; return ring?.length ? ring : undefined; }
  #legacy(): string | undefined { return this.#held().key; }
  #withLegacy(ring: KeyRing): KeyRing { const legacy = this.#legacy(); return legacy ? ringsMerged([{ epoch: FIRST_EPOCH, key: legacy }], ring) : ring; }
  #opening(): KeyRing { return this.#withLegacy(this.#ring() ?? []); }

  #keepRing(ring: KeyRing): KeyRing {
    const before = this.#ring() ?? [], kept = ringsMerged(before, ring), legacy = this.#legacy();
    this.#write(KEY_FILE, { ring: kept, ...(legacy ? { key: legacy } : {}) });
    const s = this.#synced();
    if (s.waiting?.length && kept.length > before.length) this.#write(SYNC_FILE, { ...s, seq: 0, waiting: [] });
    return kept;
  }

  #earlier(name: string): string { return join(this.d.folder, name); }
  #readEarlier<T>(name: string): T | undefined { try { return existsSync(this.#earlier(name)) ? JSON.parse(readFileSync(this.#earlier(name), "utf8")) as T : undefined; } catch { return undefined; } }
  #owners(): Record<string, string> { return this.#readEarlier<Record<string, string>>(OWNERS_FILE) ?? {}; }
  #own(ids: readonly string[], user: string): void {
    const owners = this.#owners(), fresh = ids.filter((id) => owners[id] !== user);
    if (!fresh.length) return;
    const p = this.#earlier(OWNERS_FILE);
    lockedChange(p, () => writeAtomically(p, JSON.stringify({ ...this.#owners(), ...Object.fromEntries(fresh.map((id) => [id, user])) }), { mode: 0o600 }));
  }

  #reserved(): ReadonlySet<string> { return new Set(Object.keys(this.#readEarlier<Synced>(SYNC_FILE)?.versions ?? {})); }

  #ownLocal(user: string): void {
    const owners = this.#owners(), reserved = this.#reserved();
    this.#own(sharedRecords(this.d.file).map((r) => r.id).filter((id) => owners[id] === undefined && !reserved.has(id)), user);
  }

  async #claimEarlier(user: string, me: Identity): Promise<void> {
    const key = this.#readEarlier<{ key?: string }>(KEY_FILE)?.key;
    if (!key || existsSync(this.#path(KEY_FILE)) || !await this.#proves(user, key)) return;
    this.#own([...this.#reserved()], user);
    this.#move(KEY_FILE);
    if (await this.#earlierAgreementIsMine(user, me)) this.#move(AGREEMENT_FILE);
    rmSync(this.#earlier(SYNC_FILE), { force: true });
  }

  async #proves(user: string, key: string): Promise<boolean> {
    const records = (await this.#call<{ records: Sealed[] }>("GET", "/api/account/memory?since=0")).value.records.filter((r) => r.epoch === FIRST_EPOCH && !r.deleted);
    for (const r of records) if (await openRecordIn([{ epoch: FIRST_EPOCH, key }], user, r, r.sealed) !== undefined) return true;
    return false;
  }

  async #earlierAgreementIsMine(user: string, me: Identity): Promise<boolean> {
    const saved = this.#readEarlier<{ saved: string }>(AGREEMENT_FILE)?.saved;
    if (!saved || existsSync(this.#path(AGREEMENT_FILE))) return false;
    const earlier = (await importAgreementKey(saved)).publicKey;
    const keys = (await this.#call<Keys>("GET", "/api/account/memory-keys")).value;
    const mine = keys.agreements.find((a) => a.computer === keys.computer && a.agreement === earlier);
    return mine !== undefined && mine.identity === me.publicKey && await agreementKeySigned(mine.identity, mine.agreement, user, mine.sig);
  }

  #move(name: string): void {
    if (!existsSync(this.#earlier(name))) return;
    writeAtomically(this.#path(name), readFileSync(this.#earlier(name)), { mode: 0o600 });
    rmSync(this.#earlier(name));
  }

  async #dir(): Promise<void> {
    const user = await this.#userId();
    if (!ACCOUNT_ID.test(user)) throw new Error(SIGN_IN_FIRST);
    const dir = join(this.d.folder, ACCOUNTS_FOLDER, user);
    if (dir === this.#at) return;
    this.#standing = "waiting";
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.#at = dir;
  }

  async #agreement(): Promise<AgreementKey> {
    const saved = this.#read<{ saved: string }>(AGREEMENT_FILE)?.saved;
    if (saved) return importAgreementKey(saved);
    const made = await newAgreementKey();
    this.#write(AGREEMENT_FILE, { saved: made.saved });
    return made.key;
  }

  async #call<T>(method: string, path: string, body?: unknown): Promise<{ status: number; value: T }> {
    const a = this.d.account();
    if (!a) throw new Error(SIGN_IN_FIRST);
    const res = await this.d.send(`${a.server.replace(/\/+$/, "")}${path}`, { method, headers: { authorization: `Bearer ${a.token}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(CALL_MS) });
    return { status: res.status, value: await res.json().catch(() => undefined) as T };
  }

  async #userId(): Promise<string> {
    const a = this.d.account();
    if (!a) throw new Error(SIGN_IN_FIRST);
    if (this.#user?.token === a.token) return this.#user.id;
    const me = (await this.#call<{ user: { id?: unknown } | null }>("GET", "/api/account/me")).value;
    if (typeof me?.user?.id !== "string") throw new Error(SIGN_IN_FIRST);
    this.#user = { token: a.token, id: me.user.id };
    return me.user.id;
  }

  #queued(work: () => Promise<void>): Promise<void> {
    const next = this.#running.then(work, work);
    this.#running = next.catch(() => undefined);
    return next;
  }

  async #context(): Promise<Context> {
    await this.#dir();
    const user = await this.#userId(), me = await this.d.identity();
    await this.#claimEarlier(user, me);
    const agree = await this.#agreement();
    let keys = (await this.#call<Keys>("GET", "/api/account/memory-keys")).value;
    if (!keys.agreements.some((x) => x.computer === keys.computer && x.agreement === agree.publicKey)) {
      await this.#call("PUT", "/api/account/memory-keys/agreement", { agreement: agree.publicKey, sig: await signAgreementKey(me, agree.publicKey, user) });
      keys = (await this.#call<Keys>("GET", "/api/account/memory-keys")).value;
    }
    return { keys, user, me, agree, trusted: await this.#trusted(keys, user) };
  }

  async #trusted(keys: Keys, user: string): Promise<Agreement[]> {
    const pins = this.#read<Record<string, string>>(PINS_FILE) ?? {};
    const checked = await Promise.all(keys.agreements.map(async (a) => {
      if (pins[a.computer] !== undefined && pins[a.computer] !== a.identity) { this.d.noted(identityChangedSaid(a.name)); return false; }
      return await computerIdOf(a.identity).catch(() => "") === a.computer && await agreementKeySigned(a.identity, a.agreement, user, a.sig);
    }));
    const trusted = keys.agreements.filter((_, i) => checked[i]);
    const unseen = trusted.filter((a) => pins[a.computer] === undefined);
    if (unseen.length) this.#write(PINS_FILE, { ...pins, ...Object.fromEntries(unseen.map((a) => [a.computer, a.identity])) });
    return trusted;
  }

  async status(): Promise<AccountMemoryState> {
    if (this.#standing !== "on") return { state: this.#standing };
    const asks = (await this.#call<{ asks: { id: string; key: string }[] }>("GET", "/api/account/memory-unlocks")).value.asks;
    return { state: "on", records: sharedRecords(this.d.file).length, cloud: await Promise.all(asks.map(async (a) => ({ id: a.id, code: await deviceCode(a.key) }))) };
  }

  unlockCloud(id: string, checked: string): Promise<void> {
    return this.#queued(async () => {
      if (!this.d.account()) throw new Error(NOT_HELD);
      await this.#dir();
      if (!this.#ring()) throw new Error(NOT_HELD);
      const ask = (await this.#call<{ asks: { id: string; key: string }[] }>("GET", "/api/account/memory-unlocks")).value.asks.find((a) => a.id === id);
      if (!ask) { this.d.changed(); return; }
      if (await deviceCode(ask.key) !== checked) throw new Error(UNLOCK_CODE_CHANGED);
      const put = await this.#call("PUT", `/api/account/memory-unlocks/${id}`, { envelope: await sealRing(this.#opening(), await this.#userId(), await this.d.identity(), ask.key) });
      if (put.status !== 200) throw new Error("The memory could not be unlocked for that cloud session.");
      this.d.changed();
    });
  }

  restart(): Promise<void> {
    return this.#queued(async () => {
      const c = await this.#context(), ring = this.#opening();
      if (c.keys.held && newestEpoch(ring) !== c.keys.epoch) throw new Error(STILL_HELD);
      if (!c.keys.held && !await this.#nextEpoch(c, [...ring, ...ringAfter(c.keys.epoch)])) throw new Error(STILL_HELD);
      await this.#records(c);
      this.d.changed();
    });
  }

  sync(): Promise<void> {
    if (this.#syncing) { this.#again = true; return this.#syncing; }
    this.#syncing = this.#queued(async () => {
      do {
        this.#again = false;
        if (this.d.account()) await this.#records(await this.#context());
      } while (this.#again);
      this.d.changed();
    }).finally(() => { this.#syncing = undefined; });
    return this.#syncing;
  }

  async #records(c: Context): Promise<void> {
    const ring = await this.#settle(c);
    if (!ring || newestEpoch(ring) !== c.keys.epoch) { this.#standing = c.keys.epoch > 0 && !c.keys.held ? "lost" : ring ? "paused" : "waiting"; return; }
    this.#ownLocal(c.user);
    await this.#pull(this.#opening(), c.user);
    this.#standing = await this.#push(ring, c.user) && !c.keys.rotate ? "on" : "paused";
  }

  async #settle(c: Context): Promise<KeyRing | undefined> {
    const { keys } = c;
    let ring = this.#ring();
    const got = keys.ring && !ring?.some((k) => k.epoch === keys.ring!.epoch) && await this.#openRing(c, keys.ring);
    if (got) ring = this.#keepRing(got);
    if (ring) return this.#asHolder(c, ring);
    const legacy = this.#legacy();
    if (keys.epoch === 0) return this.#nextEpoch(c, legacy ? ringWith([], fromBase64Url(legacy)) : ringWith([]));
    if (legacy && keys.epoch === FIRST_EPOCH && !keys.held) return this.#adopt(c, [{ epoch: FIRST_EPOCH, key: legacy }]);
    return undefined;
  }

  async #openRing(c: Context, envelope: Envelope): Promise<KeyRing | undefined> {
    try { return await openRing(envelope, c.user, c.agree, new Set(c.trusted.map((a) => a.identity))); } catch { this.d.noted(ringSkippedSaid); return undefined; }
  }

  async #asHolder(c: Context, ring: KeyRing): Promise<KeyRing> {
    const { keys } = c;
    if (newestEpoch(ring) !== keys.epoch) return ring;
    if (keys.rotate) return await this.#nextEpoch(c, ringWith(ring)) ?? ring;
    for (const peer of c.trusted) if (peer.epoch !== keys.epoch) await this.#call("PUT", `/api/account/memory-keys/ring/${peer.computer}`, { envelope: await sealRing(this.#withLegacy(ring), c.user, c.me, peer.agreement) });
    return ring;
  }

  async #ringsFor(c: Context, ring: KeyRing): Promise<Record<string, Envelope>> {
    const others = c.trusted.filter((a) => a.computer !== c.keys.computer);
    return Object.fromEntries(await Promise.all([{ computer: c.keys.computer, agreement: c.agree.publicKey }, ...others].map(async (a) => [a.computer, await sealRing(this.#withLegacy(ring), c.user, c.me, a.agreement)] as const)));
  }

  async #nextEpoch(c: Context, next: KeyRing): Promise<KeyRing | undefined> {
    const made = await this.#call<{ epoch: number }>("POST", "/api/account/memory-keys/epoch", { from: c.keys.epoch, rings: await this.#ringsFor(c, next) });
    if (made.status !== 200) return undefined;
    this.#keepRing(next);
    c.keys = { ...c.keys, epoch: newestEpoch(next), rotate: false, held: true };
    return next;
  }

  async #adopt(c: Context, ring: KeyRing): Promise<KeyRing | undefined> {
    const adopted = await this.#call("POST", "/api/account/memory-keys/adopt", { rings: await this.#ringsFor(c, ring) });
    if (adopted.status !== 200) return undefined;
    this.#keepRing(ring);
    return ring;
  }

  async #pull(ring: KeyRing, user: string): Promise<void> {
    for (;;) {
      const s = this.#synced();
      const page = (await this.#call<{ records: Sealed[]; more: boolean }>("GET", `/api/account/memory?since=${s.seq}`)).value;
      await this.#take(ring, user, s, page.records, true);
      if (!page.more) break;
    }
    const waiting = this.#synced().waiting ?? [];
    if (waiting.length) this.d.noted(notesSkippedSaid(waiting.length));
  }

  async #take(ring: KeyRing, user: string, s: Synced, records: readonly Sealed[], advance: boolean): Promise<void> {
    const upserts: MemoryRecord[] = [], removed: string[] = [], before = { ...s.hashes }, waiting = new Set(s.waiting ?? []);
    for (const r of records) {
      if (advance) s.seq = Math.max(s.seq, r.seq);
      if (s.versions[r.id] === r.version) continue;
      const read = await this.#readRecord(ring, user, r);
      if (read === UNREADABLE) { waiting.add(r.id); continue; }
      waiting.delete(r.id);
      s.versions[r.id] = r.version;
      if (read === GONE) { removed.push(r.id); delete s.hashes[r.id]; }
      else if (read !== LOST) { upserts.push(read); s.hashes[r.id] = recordHash(read); }
    }
    this.#own(upserts.map((u) => u.id), user);
    applyShared(this.d.file, upserts, removed, (id) => before[id]);
    s.waiting = [...waiting];
    this.#write(SYNC_FILE, s);
  }

  async #rebase(user: string, s: Synced, current: Sealed): Promise<void> {
    if (current.version > 0) { await this.#take(this.#opening(), user, s, [current], false); return; }
    delete s.versions[current.id];
    delete s.hashes[current.id];
    this.#write(SYNC_FILE, s);
  }

  async #readRecord(ring: KeyRing, user: string, r: Sealed): Promise<MemoryRecord | Unread> {
    if (!keysOfEpoch(ring, r.epoch).length) return r.epoch < oldestEpoch(ring) ? LOST : UNREADABLE;
    const text = await openRecordIn(ring, user, r, r.sealed);
    if (text === undefined) return UNREADABLE;
    return r.deleted ? GONE : parseRecords(text).records[0] ?? UNREADABLE;
  }

  async #push(ring: KeyRing, user: string, tries: Map<string, number> = new Map()): Promise<boolean> {
    const s = this.#synced(), epoch = newestEpoch(ring), key = writingKey(ring), waiting = new Set(s.waiting ?? []);
    const owners = this.#owners(), local = sharedRecords(this.d.file).filter((r) => !waiting.has(r.id) && owners[r.id] === user);
    const writes = [
      ...local.filter((r) => s.hashes[r.id] !== recordHash(r)).map((r) => ({ id: r.id, text: recordText(r), hash: recordHash(r), deleted: false })),
      ...Object.keys(s.versions).filter((id) => s.hashes[id] !== undefined && !local.some((r) => r.id === id) && !waiting.has(id)).map((id) => ({ id, text: "", hash: "", deleted: true })),
    ];
    let refused = false;
    for (const w of writes) {
      const tried = tries.get(w.id) ?? 0;
      if (tried >= MOST_TRIES) { refused = true; continue; }
      tries.set(w.id, tried + 1);
      const base = s.versions[w.id] ?? 0;
      const put = await this.#call<{ version: number; seq: number; epoch?: number; current?: Sealed }>("PUT", `/api/account/memory/${w.id}`, { base, epoch, sealed: await sealRecord(key, user, { id: w.id, version: base + 1, epoch, deleted: w.deleted }, w.text), deleted: w.deleted });
      if (put.status === 409 && put.value.epoch !== undefined) { this.#write(SYNC_FILE, s); return false; }
      if (put.status === 409 && put.value.current) { await this.#rebase(user, s, put.value.current); return this.#push(ring, user, tries); }
      if (put.status !== 200) { refused = true; continue; }
      s.versions[w.id] = put.value.version;
      if (w.deleted) delete s.hashes[w.id]; else s.hashes[w.id] = w.hash;
    }
    this.#write(SYNC_FILE, s);
    return !refused;
  }
}
