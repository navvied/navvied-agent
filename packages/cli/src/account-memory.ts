import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { applyShared, lockedChange, parseRecords, recordText, sharedRecords, writeAtomically, type MemoryRecord } from "@navvied/engine";
import { deviceCode, fromBase64Url, importAgreementKey, newAgreementKey, newMemoryKey, openRecord, sealRecord, signAgreementKey, toBase64Url, unwrapMemoryKey, wrapMemoryKey, type AgreementKey, type Envelope, type Identity } from "@navvied/protocol";

export const KEY_FILE = "memory-key.json";
export const AGREEMENT_FILE = "memory-agreement.json";
export const SYNC_FILE = "memory-sync.json";
export const HISTORY_FILE = "memory.history.md";

export interface MemoryAccount { server: string; token: string }
export interface Peer { computer: string; name: string; code: string }
export type AccountMemoryState =
  | { state: "off"; code: string }
  | { state: "waiting"; code: string }
  | { state: "offer"; code: string; from: Peer }
  | { state: "on"; code: string; records: number; asking: Peer[] };

interface Agreement { computer: string; name: string; identity: string; agreement: string; sig: string }
interface Keys { computer: string; agreements: Agreement[]; envelope?: Envelope }
interface Sealed { id: string; version: number; seq: number; sealed: string; deleted: boolean }
interface Synced { seq: number; versions: Record<string, number>; hashes: Record<string, string>; trusted: string[] }

export interface AccountMemoryDeps {
  send: typeof fetch;
  account: () => MemoryAccount | undefined;
  identity: () => Promise<Identity>;
  file: string;
  folder: string;
  changed: () => void;
}

const hashOf = (text: string): string => createHash("sha256").update(text).digest("hex");
const empty = (): Synced => ({ seq: 0, versions: {}, hashes: {}, trusted: [] });

export class AccountMemory {
  #running: Promise<void> = Promise.resolve();
  #keys: Keys | undefined;
  #code = "";
  #user: { token: string; id: string } | undefined;

  constructor(private readonly d: AccountMemoryDeps) {}

  #path(name: string): string { return join(this.d.folder, name); }
  #read<T>(name: string): T | undefined { try { return existsSync(this.#path(name)) ? JSON.parse(readFileSync(this.#path(name), "utf8")) as T : undefined; } catch { return undefined; } }
  #write(name: string, value: unknown): void { const p = this.#path(name); lockedChange(p, () => writeAtomically(p, JSON.stringify(value), { mode: 0o600 })); }
  #synced(): Synced { return this.#read<Synced>(SYNC_FILE) ?? empty(); }
  #memoryKey(): Uint8Array<ArrayBuffer> | undefined { const k = this.#read<{ key: string }>(KEY_FILE)?.key; return k ? fromBase64Url(k) : undefined; }

  async #agreement(): Promise<AgreementKey> {
    const saved = this.#read<{ saved: string }>(AGREEMENT_FILE)?.saved;
    if (saved) return importAgreementKey(saved);
    const made = await newAgreementKey();
    this.#write(AGREEMENT_FILE, { saved: made.saved });
    return made.key;
  }

  async #call<T>(method: string, path: string, body?: unknown): Promise<{ status: number; value: T }> {
    const a = this.d.account();
    if (!a) throw new Error("Sign in to keep memory across your computers.");
    const res = await this.d.send(`${a.server.replace(/\/+$/, "")}${path}`, { method, headers: { authorization: `Bearer ${a.token}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20_000) });
    return { status: res.status, value: await res.json().catch(() => undefined) as T };
  }

  async #userId(): Promise<string> {
    const a = this.d.account();
    if (!a) throw new Error("Sign in to keep memory across your computers.");
    if (this.#user?.token === a.token) return this.#user.id;
    const me = (await this.#call<{ user: { id?: unknown } | null }>("GET", "/api/account/me")).value;
    if (typeof me?.user?.id !== "string") throw new Error("Sign in to keep memory across your computers.");
    this.#user = { token: a.token, id: me.user.id };
    return me.user.id;
  }

  #queued(work: () => Promise<void>): Promise<void> {
    const next = this.#running.then(work, work);
    this.#running = next.catch(() => undefined);
    return next;
  }

  async #refresh(): Promise<Keys> {
    const user = await this.#userId(), me = await this.d.identity(), agree = await this.#agreement();
    this.#code ||= await deviceCode(me.publicKey);
    let keys = (await this.#call<Keys>("GET", "/api/account/memory-keys")).value;
    if (!keys.agreements.some((x) => x.computer === keys.computer && x.agreement === agree.publicKey)) {
      await this.#call("PUT", "/api/account/memory-keys/agreement", { agreement: agree.publicKey, sig: await signAgreementKey(me, agree.publicKey, user) });
      keys = (await this.#call<Keys>("GET", "/api/account/memory-keys")).value;
    }
    this.#keys = keys;
    return keys;
  }

  async #peer(identity: string, a: Agreement | undefined): Promise<Peer> { return { computer: a?.computer ?? "", name: a?.name ?? "another computer", code: await deviceCode(identity) }; }

  async status(): Promise<AccountMemoryState> {
    if (!this.d.account()) return { state: "off", code: "" };
    const keys = await this.#refresh();
    const key = this.#memoryKey(), synced = this.#synced();
    if (key) {
      const asking = await Promise.all(keys.agreements.filter((x) => x.computer !== keys.computer && !synced.trusted.includes(x.identity) && x.identity !== "").map((x) => this.#peer(x.identity, x)));
      return { state: "on", code: this.#code, records: sharedRecords(this.d.file).length, asking };
    }
    if (keys.envelope) return { state: "offer", code: this.#code, from: await this.#peer(keys.envelope.from, keys.agreements.find((x) => x.identity === keys.envelope!.from)) };
    const any = (await this.#call<{ records: Sealed[] }>("GET", "/api/account/memory?since=0")).value.records.length > 0;
    return { state: any ? "waiting" : "off", code: this.#code };
  }

  turnOn(): Promise<void> {
    return this.#queued(async () => {
      if (this.#memoryKey()) return;
      const keys = await this.#refresh();
      if (keys.envelope || (await this.#call<{ records: Sealed[] }>("GET", "/api/account/memory?since=0")).value.records.length) throw new Error("Another computer already keeps this account's memory. Allow this computer there.");
      this.#write(KEY_FILE, { key: toBase64Url(newMemoryKey()) });
      await this.#syncNow();
    });
  }

  allow(computer: string): Promise<void> {
    return this.#queued(async () => {
      const key = this.#memoryKey();
      if (!key || !this.d.account()) throw new Error("This computer does not keep the account's memory.");
      const keys = await this.#refresh();
      const peer = keys.agreements.find((x) => x.computer === computer);
      if (!peer) throw new Error("That computer is not asking.");
      const envelope = await wrapMemoryKey(key, await this.#userId(), await this.d.identity(), peer.agreement);
      const put = await this.#call("PUT", `/api/account/memory-keys/envelope/${computer}`, { envelope });
      if (put.status !== 200) throw new Error("The key could not be handed to that computer.");
      const s = this.#synced();
      this.#write(SYNC_FILE, { ...s, trusted: [...new Set([...s.trusted, peer.identity])] });
      this.d.changed();
    });
  }

  accept(): Promise<void> {
    return this.#queued(async () => {
      const keys = await this.#refresh();
      if (!keys.envelope) throw new Error("No computer has offered the account's memory.");
      const key = await unwrapMemoryKey(keys.envelope, await this.#userId(), await this.#agreement(), new Set([keys.envelope.from]));
      this.#write(KEY_FILE, { key: toBase64Url(key) });
      const s = this.#synced();
      this.#write(SYNC_FILE, { ...s, trusted: [...new Set([...s.trusted, keys.envelope.from])] });
      await this.#syncNow();
    });
  }

  sync(): Promise<void> { return this.#queued(() => this.#syncNow()); }

  async #syncNow(): Promise<void> {
    const key = this.#memoryKey();
    if (!key || !this.d.account()) return;
    const user = await this.#userId();
    await this.#pull(key, user);
    await this.#push(key, user);
    this.d.changed();
  }

  async #pull(key: Uint8Array<ArrayBuffer>, user: string): Promise<void> {
    let s = this.#synced();
    for (;;) {
      const page = (await this.#call<{ records: Sealed[]; more: boolean }>("GET", `/api/account/memory?since=${s.seq}`)).value;
      const upserts: MemoryRecord[] = [], removed: string[] = [];
      for (const r of page.records) {
        s.seq = Math.max(s.seq, r.seq);
        if (s.versions[r.id] === r.version) continue;
        s.versions[r.id] = r.version;
        if (r.deleted) { removed.push(r.id); delete s.hashes[r.id]; continue; }
        const text = await openRecord(key, user, r.id, r.version, r.sealed);
        const record = parseRecords(text).records[0];
        if (!record) continue;
        upserts.push(record);
        s.hashes[r.id] = hashOf(recordText(record));
      }
      this.#keepLosers(upserts);
      applyShared(this.d.file, upserts, removed);
      this.#write(SYNC_FILE, s);
      if (!page.more) return;
      s = this.#synced();
    }
  }

  #keepLosers(incoming: readonly MemoryRecord[]): void {
    const s = this.#synced();
    const here = new Map(sharedRecords(this.d.file).map((r) => [r.id, r]));
    const lost = incoming.flatMap((r) => { const mine = here.get(r.id); return mine && s.hashes[r.id] !== hashOf(recordText(mine)) && recordText(mine) !== recordText(r) ? [recordText(mine)] : []; });
    if (!lost.length) return;
    const history = join(dirname(this.d.file), HISTORY_FILE);
    lockedChange(history, () => writeAtomically(history, `${existsSync(history) ? readFileSync(history, "utf8") : ""}${lost.join("")}`, { mode: "kept" }));
  }

  async #push(key: Uint8Array<ArrayBuffer>, user: string): Promise<void> {
    const s = this.#synced();
    const local = sharedRecords(this.d.file);
    const writes = [
      ...local.filter((r) => s.hashes[r.id] !== hashOf(recordText(r))).map((r) => ({ id: r.id, text: recordText(r), deleted: false })),
      ...Object.keys(s.versions).filter((id) => s.hashes[id] !== undefined && !local.some((r) => r.id === id)).map((id) => ({ id, text: "", deleted: true })),
    ];
    for (const w of writes) {
      const base = s.versions[w.id] ?? 0;
      const put = await this.#call<{ version: number; seq: number }>("PUT", `/api/account/memory/${w.id}`, { base, sealed: await sealRecord(key, user, w.id, base + 1, w.text), deleted: w.deleted });
      if (put.status === 409) { this.#write(SYNC_FILE, s); await this.#pull(key, user); return this.#push(key, user); }
      if (put.status !== 200) continue;
      s.versions[w.id] = put.value.version;
      if (w.deleted) delete s.hashes[w.id]; else s.hashes[w.id] = hashOf(w.text);
    }
    this.#write(SYNC_FILE, s);
  }
}
