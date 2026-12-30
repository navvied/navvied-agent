import { appendLine, flushSoon, removeState, writeAtomically } from "./state-file.ts";
import { existsSync, readFileSync, readdirSync, rmSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { historyStepOf, type HistoryItem, type HistoryStep } from "@navvied/protocol";
import { parseLenient } from "./lenient-json.ts";
import { OUTCOME_UNKNOWN } from "./stop-words.ts";
import { apartWorkOf } from "./apart.ts";
import { knownHelpersOf } from "./known-helpers.ts";
import type { Message, SessionState, SessionStore, SessionSummary } from "./types.ts";

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;
const LOG = ".jsonl";
const OLD = ".json";
const LOG_VERSION = 2;
const HELPERS = "helpers";
const TAIL_COMPARED = 4;
const RECORDS_BEFORE_REWRITE = 200;
export const STOPPED_PART_WAY = "This conversation stopped part-way (the program closed before the turn ended). Send a message to go on.";

interface LogRecord { v?: number; state?: SessionState; from?: number; add?: Message[] }
interface Written { kept: Message[]; tail: string[]; records: number; state: SessionState | undefined }

const textOr = (path: string): string | undefined => { try { return readFileSync(path, "utf8"); } catch { return undefined; } };
const tailOf = (messages: readonly Message[]): string[] => messages.slice(-TAIL_COMPARED).map((m) => JSON.stringify(m));

const firstChange = (messages: readonly Message[], w: Written): number => {
  const tailFrom = Math.max(0, w.kept.length - TAIL_COMPARED), n = Math.min(messages.length, w.kept.length);
  for (let i = 0; i < n; i++) {
    if (messages[i] !== w.kept[i]) return i;
    if (i >= tailFrom && JSON.stringify(messages[i]) !== w.tail[i - tailFrom]) return i;
  }
  return n;
};

const applied = (text: string): { messages: Message[]; state: SessionState | undefined; records: number } => {
  const messages: Message[] = [];
  let state: SessionState | undefined, records = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let r: LogRecord;
    try { r = JSON.parse(line) as LogRecord; } catch { continue; }
    records++;
    if (r.state) state = stateOf(r.state);
    if (typeof r.from === "number") messages.length = Math.min(messages.length, r.from);
    if (Array.isArray(r.add)) messages.push(...r.add);
  }
  return { messages, state, records };
};

const answeredOpenCalls = (messages: Message[]): Message[] => {
  const last = messages.findLastIndex((m) => m.role === "assistant" && m.toolCalls?.length);
  if (last < 0) return messages;
  const answered = new Set(messages.slice(last + 1).flatMap((m) => (m.role === "tool" && m.toolCallId ? [m.toolCallId] : [])));
  const open = messages[last]!.toolCalls!.filter((c) => !answered.has(c.id));
  return open.length ? [...messages, ...open.map((c): Message => ({ role: "tool", toolCallId: c.id, content: OUTCOME_UNKNOWN }))] : messages;
};

export class FileSessionStore implements SessionStore {
  readonly #written = new Map<string, Written>();

  constructor(private readonly dir: string) {}

  private file(id: string, ext = LOG): string {
    return join(this.dir, `${this.#safe(id)}${ext}`);
  }

  #safe(id: string): string {
    if (!SAFE_ID.test(id)) throw new Error("invalid session id");
    return id;
  }

  save(id: string, messages: Message[], state: SessionState | undefined = this.state(id)): void {
    const w = this.#written.get(id);
    const from = w && w.records < RECORDS_BEFORE_REWRITE ? firstChange(messages, w) : 0;
    const whole = !w || (from === 0 && w.kept.length > 0);
    const record: LogRecord = whole ? {} : {
      ...(JSON.stringify(w.state ?? {}) !== JSON.stringify(state ?? {}) ? { state: state ?? {} } : {}),
      ...(from < w.kept.length ? { from } : {}),
      ...(from < messages.length ? { add: messages.slice(from) } : {}),
    };
    this.#written.delete(id);
    if (whole) this.#rewrite(id, messages, state);
    else if (Object.keys(record).length) this.#append(id, record);
    const records = whole ? 1 : w.records + (Object.keys(record).length ? 1 : 0);
    this.#written.set(id, { kept: [...messages], tail: tailOf(messages), records, state: structuredClone(state) });
  }

  #rewrite(id: string, messages: Message[], state: SessionState | undefined): void {
    const file = this.file(id), replaces = this.has(id);
    writeAtomically(file, `${JSON.stringify({ v: LOG_VERSION, ...(state ? { state } : {}), add: messages })}\n`, { durable: replaces });
    if (!replaces) flushSoon(file);
    if (existsSync(this.file(id, OLD))) removeState(this.file(id, OLD));
  }

  #append(id: string, record: LogRecord): void { appendLine(this.file(id), `${JSON.stringify(record)}\n`); }

  #read(id: string): { messages: Message[]; state: SessionState | undefined } | null {
    if (!SAFE_ID.test(id)) return null;
    const log = textOr(this.file(id));
    if (log !== undefined) return applied(log);
    try {
      const data = JSON.parse(readFileSync(this.file(id, OLD), "utf8")) as { messages?: Message[]; state?: unknown };
      return Array.isArray(data.messages) ? { messages: data.messages, state: stateOf(data.state) } : null;
    } catch { return null; }
  }

  state(id: string): SessionState | undefined { return this.#written.get(id)?.state ?? this.#read(id)?.state; }

  has(id: string): boolean { return SAFE_ID.test(id) && (existsSync(this.file(id)) || existsSync(this.file(id, OLD))); }

  load(id: string): Message[] | null {
    const read = this.#read(id);
    return read ? answeredOpenCalls(read.messages) : null;
  }

  stamp(id: string, updatedMs: number): void {
    for (const ext of [LOG, OLD]) if (existsSync(this.file(id, ext))) utimesSync(this.file(id, ext), updatedMs / 1000, updatedMs / 1000);
  }

  savedAt(id: string): number { try { return statSync(this.file(id)).mtimeMs; } catch { return 0; } }

  helpersOf(id: string): FileSessionStore { return new FileSessionStore(join(this.dir, HELPERS, this.#safe(id))); }

  remove(id: string): void {
    rmSync(join(this.dir, HELPERS, this.#safe(id)), { recursive: true, force: true });
    for (const ext of [LOG, OLD]) removeState(this.file(id, ext));
    this.#written.delete(id);
  }

  list(limit = 50, before = Number.POSITIVE_INFINITY): SessionSummary[] {
    let names: string[];
    try { names = readdirSync(this.dir); } catch { return []; }
    const found = new Map<string, number>();
    for (const name of names) {
      const id = /^([A-Za-z0-9_-]{1,80})\.jsonl?$/.exec(name)?.[1];
      if (!id) continue;
      try { const updated = statSync(join(this.dir, name)).mtimeMs; if (Math.round(updated) < before) found.set(id, Math.max(found.get(id) ?? 0, updated)); } catch { continue; }
    }
    const out: SessionSummary[] = [];
    for (const [id, updated] of [...found].sort((a, b) => b[1] - a[1])) {
      if (out.length >= limit) break;
      const messages = this.load(id);
      if (!messages?.length) continue;
      out.push({ id, updated: Math.round(updated), messages: messages.length, title: titleOf(messages) });
    }
    return out;
  }
}

const textOf = (m: Message): string => (typeof m.content === "string" ? m.content : (m.content ?? []).map((p) => (p.type === "text" ? p.text : "")).join(" "));

export function titleOf(messages: Message[]): string {
  const first = messages.find((m) => m.role === "user" && !m.context && textOf(m).trim());
  const line = first ? textOf(first).replace(/\s+/g, " ").trim() : "";
  return line.length > 60 ? `${line.slice(0, 59)}…` : line || "Conversation";
}

export function historyOf(messages: Message[], most = 200): HistoryItem[] {
  const items: HistoryItem[] = [];
  const steps = new Map<string, HistoryStep>();
  for (const m of messages) {
    if (m.summary) { if (m.role === "user") items.push({ k: "summary", text: "" }); continue; }
    if (m.context) continue;
    if (m.role === "user") { const t = textOf(m).trim(); if (t) items.push({ k: "user", text: t }); }
    else if (m.role === "tool") { const step = steps.get(m.toolCallId ?? ""); if (step) step.output = textOf(m); }
    else if (m.role === "assistant") {
      const t = textOf(m).trim();
      if (t) items.push({ k: "assistant", text: t });
      for (const c of m.toolCalls ?? []) {
        const step = historyStepOf({ input: parseLenient(c.arguments) });
        steps.set(c.id, step);
        items.push({ k: "tool", text: c.name, step });
      }
    }
  }
  return items.slice(-most);
}

const stateOf = (raw: unknown): SessionState | undefined => {
  if (typeof raw !== "object" || raw === null) return undefined;
  const r = raw as { outsideSeen?: unknown; turnOpen?: unknown; rests?: unknown; apart?: unknown; helpers?: unknown; summary?: { text?: unknown; covers?: unknown } }, text = r.summary?.text, covers = r.summary?.covers, apart = apartWorkOf(r.apart), helpers = knownHelpersOf(r.helpers);
  return { ...(r.outsideSeen === true ? { outsideSeen: true as const } : {}), ...(r.turnOpen === true ? { turnOpen: true as const } : {}), ...(typeof text === "string" && text && typeof covers === "number" && Number.isInteger(covers) && covers > 0 ? { summary: { text, covers } } : {}), ...(r.rests === true ? { rests: true as const } : {}), ...(apart.length ? { apart } : {}), ...(helpers.length ? { helpers } : {}) };
};

export const stateToCopy = (state: SessionState | undefined): SessionState | undefined => state && { ...(state.summary ? { summary: state.summary } : {}), ...(state.outsideSeen ? { outsideSeen: true } : {}) };

export class MemorySessionStore implements SessionStore {
  #sessions = new Map<string, Message[]>();
  #states = new Map<string, SessionState>();
  save(id: string, messages: Message[], state?: SessionState): void { this.#sessions.set(id, structuredClone(messages)); if (state) this.#states.set(id, structuredClone(state)); }
  state(id: string): SessionState | undefined { const s = this.#states.get(id); return s ? structuredClone(s) : undefined; }
  load(id: string): Message[] | null { const m = this.#sessions.get(id); return m ? structuredClone(m) : null; }
}
