import { NotSaved, STATE_WORDS, registerSecrets, changeIfPossible, isNumber, listOf, lockedChange, optional, readState, shaped, writeAtomically } from "@navvied/engine";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { statSync } from "node:fs";
import { basename } from "node:path";
import { PEER_NAME } from "./a2a-config.ts";

export interface PeerToken { name: string; hash: string; scope: "ask"; createdAt: number; lastUsed?: number }

const PREFIX = "navvied-a2a-";
export const hashOf = (token: string): string => createHash("sha256").update(token).digest("hex");
const same = (a: string, b: string): boolean => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
const valid = (t: unknown): t is PeerToken => { const x = t as PeerToken; return typeof x === "object" && x !== null && typeof x.name === "string" && typeof x.hash === "string" && /^[0-9a-f]{64}$/.test(x.hash) && typeof x.createdAt === "number" && x.scope === "ask"; };

const STAMP_EVERY_MS = 60_000;

const isHandle = (value: unknown): boolean => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
const holdsPeers = shaped({ peers: listOf((peer) => valid(peer) && optional(isNumber)(peer.lastUsed)), handle: optional(isHandle) });

export class PeerTokens {
  #list: PeerToken[] = [];
  #handle: string | undefined;
  #stamp = "";
  #saidOfDamage = "";
  constructor(private readonly path: string, private readonly now: () => number = Date.now) {}

  #load(): void {
    let stamp = "";
    try { const st = statSync(this.path); stamp = `${st.mtimeMs}:${st.size}`; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") process.emitWarning(STATE_WORDS.unreadable(basename(this.path))); }
    if (stamp && stamp === this.#stamp) return;
    this.#stamp = "";
    this.#list = [];
    const raw = readState<{ peers: PeerToken[]; handle?: string }>(this.path, holdsPeers);
    this.#handle = raw?.handle;
    this.#list = raw?.peers ?? [];
    this.#stamp = stamp;
  }

  #save(): void {
    writeAtomically(this.path, `${JSON.stringify({ ...(this.#handle ? { handle: this.#handle } : {}), peers: this.#list }, null, 2)}\n`);
    try { const st = statSync(this.path); this.#stamp = `${st.mtimeMs}:${st.size}`; } catch { this.#stamp = ""; }
  }

  list(): readonly PeerToken[] { this.#load(); return this.#list; }

  handle(): string {
    return lockedChange(this.path, () => this.#ownHandle());
  }

  #fresh(): void { this.#stamp = ""; this.#load(); }

  #ownHandle(): string {
    this.#fresh();
    if (!this.#handle) { this.#handle = randomBytes(16).toString("hex"); this.#save(); }
    return this.#handle;
  }

  add(name: string): { ok: true; token: string; hash: string } | { ok: false; error: string } {
    try { return lockedChange(this.path, () => this.#add(name)); } catch (error) {
      if (!(error instanceof NotSaved)) throw error;
      return { ok: false, error: error.message };
    }
  }

  #add(name: string): { ok: true; token: string; hash: string } | { ok: false; error: string } {
    if (!PEER_NAME.test(name)) return { ok: false, error: `"${name}" is not a name: use letters, digits, dots, dashes or underscores (at most 32)` };
    this.#fresh();
    if (this.#list.some((t) => t.name === name)) return { ok: false, error: `"${name}" has a token already. Revoke it first to make a new one.` };
    const token = `${PREFIX}${randomBytes(24).toString("base64url")}`;
    registerSecrets([token]);
    const hash = hashOf(token);
    this.#list.push({ name, hash, scope: "ask", createdAt: this.now() });
    this.#save();
    return { ok: true, token, hash };
  }

  revoke(name: string): string | undefined {
    return lockedChange(this.path, () => this.#revoke(name));
  }

  #revoke(name: string): string | undefined {
    this.#fresh();
    const gone = this.#list.find((t) => t.name === name);
    if (!gone) return undefined;
    this.#list = this.#list.filter((t) => t !== gone);
    this.#save();
    return gone.hash;
  }

  #keepUse(hash: string, at: number): void {
    changeIfPossible(this.path, () => {
      this.#fresh();
      const held = this.#list.find((t) => t.hash === hash);
      if (!held) return;
      held.lastUsed = at;
      this.#save();
    });
  }

  who(token: string): string | undefined {
    if (!token.startsWith(PREFIX)) return undefined;
    try {
      const holder = this.#holderOf(hashOf(token));
      this.#saidOfDamage = "";
      return holder;
    } catch (error) {
      if (!(error instanceof NotSaved)) throw error;
      const said = STATE_WORDS.nobodyLetIn(`${error.message} (${error.path})`);
      if (said !== this.#saidOfDamage) process.emitWarning((this.#saidOfDamage = said));
      return undefined;
    }
  }

  #holderOf(hash: string): string | undefined {
    this.#load();
    const found = this.#entry(hash);
    if (found && (!found.lastUsed || this.now() - found.lastUsed > STAMP_EVERY_MS)) this.#keepUse(hash, this.now());
    return this.#entry(hash)?.name;
  }

  #entry(hash: string): PeerToken | undefined {
    let found: PeerToken | undefined;
    for (const t of this.#list) if (same(t.hash, hash)) found = t;
    return found;
  }
}
