import { applyShared, parseRecords, recordHash, recordText, sharedRecords, type MemoryRecord } from "@navvied/engine";
import { deviceCode, newSessionKey, newestEpoch, openRecordIn, openRing, sealRecord, writingKey, type AgreementKey, type KeyRing, type MemoryCloudRecordsCommand, type MemoryCloudRefusedCommand, type MemoryCloudUnlockCommand, type MemoryCloudWrite, type SealedMemoryRecord } from "@navvied/protocol";

export type CloudMemoryCommand = MemoryCloudUnlockCommand | MemoryCloudRecordsCommand | MemoryCloudRefusedCommand;
export type CloudMemoryState = { state: "locked"; code: string } | { state: "on"; records: number };
export interface CloudMemoryDeps { write: (write: MemoryCloudWrite) => void; notice: (text: string) => void }

export const CLOUD_NOTES_STAY = "Notes for you stay in this session until you unlock them on one of your computers.";
export const cloudNoteKept = (reason: string): string => `A note for you stays in this session: ${reason}`;
export const CLOUD_RECORD_UNREADABLE = "A note for you from your computers could not be read in this session.";
const NOT_ASKED = "This session has not asked for account memory.";
const STILL_LOCKED = "Account memory is still locked in this session.";
const DELETED = "deleted";

interface Opened { ring: KeyRing; account: string }
interface Arrived { id: string; version: number; hash: string; record?: MemoryRecord }

export class CloudMemory {
  #session: AgreementKey | undefined;
  #code = "";
  #opened: Opened | undefined;
  #running: Promise<void> = Promise.resolve();
  #told = false;
  #versions = new Map<string, number>();
  #hashes = new Map<string, string>();
  #pending = new Map<string, string>();
  #held = new Set<string>();
  #toldWhy = new Set<string>();

  constructor(private readonly file: string, private readonly d: CloudMemoryDeps) {}

  async lock(): Promise<string> {
    if (!this.#session) {
      this.#session = await newSessionKey();
      this.#code = await deviceCode(this.#session.publicKey);
    }
    return this.#session.publicKey;
  }

  status(): CloudMemoryState {
    return this.#opened ? { state: "on", records: sharedRecords(this.file).length } : { state: "locked", code: this.#code };
  }

  handle(command: CloudMemoryCommand): Promise<void> {
    return this.#queued(async () => {
      if (command.cmd === "memory.cloud.unlock") await this.#unlock(command);
      else if (command.cmd === "memory.cloud.refused") this.#refused(command);
      else await this.#receive(command);
      await this.#push();
    });
  }

  changed(): Promise<void> { return this.#queued(() => this.#push()); }

  #queued(work: () => Promise<void>): Promise<void> {
    const next = this.#running.then(work, work);
    this.#running = next.catch(() => undefined);
    return next;
  }

  async #unlock(command: MemoryCloudUnlockCommand): Promise<void> {
    if (!this.#session) throw new Error(NOT_ASKED);
    this.#opened = { ring: await openRing(command.envelope, command.account, this.#session, new Set(command.trusted)), account: command.account };
    this.#retryHeld();
  }

  #refused(command: MemoryCloudRefusedCommand): void {
    this.#pending.delete(command.id);
    this.#held.add(command.id);
    if (this.#toldWhy.has(command.reason)) return;
    this.#toldWhy.add(command.reason);
    this.d.notice(cloudNoteKept(command.reason));
  }

  #retryHeld(): void {
    this.#held.clear();
    this.#toldWhy.clear();
  }

  async #receive(command: MemoryCloudRecordsCommand): Promise<void> {
    const opened = this.#opened;
    if (!opened) throw new Error(STILL_LOCKED);
    if (command.records.some((r) => r.deleted)) this.#retryHeld();
    const read = await Promise.all(command.records.map((r) => this.#read(opened, r)));
    const arrived = read.filter((a): a is Arrived => a !== undefined);
    const fresh = arrived.filter((a) => this.#pending.get(a.id) !== a.hash);
    applyShared(this.file, fresh.flatMap((a) => (a.record ? [a.record] : [])), fresh.flatMap((a) => (a.record ? [] : [a.id])), (id) => this.#hashes.get(id));
    arrived.forEach((a) => this.#settle(a));
    const unreadable = command.records.filter((_, i) => read[i] === undefined);
    if (unreadable.length) this.#unreadable(unreadable.map((r) => r.id));
  }

  async #read(opened: Opened, r: SealedMemoryRecord): Promise<Arrived | undefined> {
    const text = await openRecordIn(opened.ring, opened.account, r, r.sealed);
    if (text === undefined) return undefined;
    if (r.deleted) return { id: r.id, version: r.version, hash: DELETED };
    const record = parseRecords(text).records[0];
    return record && { id: r.id, version: r.version, hash: recordHash(record), record };
  }

  #settle(a: Arrived): void {
    this.#versions.set(a.id, a.version);
    this.#pending.delete(a.id);
    if (a.record) this.#hashes.set(a.id, a.hash); else this.#hashes.delete(a.id);
  }

  #unreadable(ids: readonly string[]): void {
    for (const id of ids) { this.#pending.delete(id); this.#held.add(id); }
    this.d.notice(CLOUD_RECORD_UNREADABLE);
  }

  async #push(): Promise<void> {
    const opened = this.#opened, local = sharedRecords(this.file);
    if (!opened) { this.#tellOnce(local.length > 0); return; }
    const epoch = newestEpoch(opened.ring), key = writingKey(opened.ring);
    const send = async (id: string, text: string, hash: string): Promise<void> => {
      const base = this.#versions.get(id) ?? 0;
      this.#pending.set(id, hash);
      this.d.write({ id, base, epoch, sealed: await sealRecord(key, opened.account, { id, version: base + 1, epoch, deleted: hash === DELETED }, text), deleted: hash === DELETED });
    };
    for (const r of local) {
      const text = recordText(r), hash = recordHash(r);
      if (this.#hashes.get(r.id) !== hash && !this.#pending.has(r.id) && !this.#held.has(r.id)) await send(r.id, text, hash);
    }
    const here = new Set(local.map((r) => r.id));
    for (const id of [...this.#hashes.keys()]) if (!here.has(id) && !this.#pending.has(id) && !this.#held.has(id)) await send(id, "", DELETED);
  }

  #tellOnce(kept: boolean): void {
    if (!kept || this.#told) return;
    this.#told = true;
    this.d.notice(CLOUD_NOTES_STAY);
  }
}
