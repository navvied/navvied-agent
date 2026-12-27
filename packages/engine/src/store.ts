import { writeAtomically } from "./state-file.ts";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { historyStepOf, type HistoryItem, type HistoryStep } from "@navvied/protocol";
import { parseLenient } from "./lenient-json.ts";
import type { Message, SessionState, SessionStore, SessionSummary } from "./types.ts";

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;

export class FileSessionStore implements SessionStore {
  constructor(private readonly dir: string) {}

  private file(id: string): string {
    if (!SAFE_ID.test(id)) throw new Error("invalid session id");
    return join(this.dir, `${id}.json`);
  }

  save(id: string, messages: Message[], state: SessionState | undefined = this.state(id)): void {
    writeAtomically(this.file(id), JSON.stringify({ version: 1, messages, ...(state ? { state } : {}) }), { durable: false });
  }

  state(id: string): SessionState | undefined {
    try { return stateOf((JSON.parse(readFileSync(this.file(id), "utf8")) as { state?: unknown }).state); } catch { return undefined; }
  }

  has(id: string): boolean { return SAFE_ID.test(id) && existsSync(this.file(id)); }

  load(id: string): Message[] | null {
    try {
      const data = JSON.parse(readFileSync(this.file(id), "utf8")) as { messages?: Message[] };
      return Array.isArray(data.messages) ? data.messages : null;
    } catch { return null; }
  }

  list(limit = 50, before = Number.POSITIVE_INFINITY): SessionSummary[] {
    let names: string[];
    try { names = readdirSync(this.dir); } catch { return []; }
    const found: { id: string; updated: number }[] = [];
    for (const name of names) {
      const id = /^([A-Za-z0-9_-]{1,80})\.json$/.exec(name)?.[1];
      if (!id) continue;
      try { const updated = statSync(join(this.dir, name)).mtimeMs; if (Math.round(updated) < before) found.push({ id, updated }); } catch { continue; }
    }
    found.sort((a, b) => b.updated - a.updated);
    const out: SessionSummary[] = [];
    for (const { id, updated } of found) {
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

const stateOf = (raw: unknown): SessionState | undefined => (typeof raw === "object" && raw !== null ? ((raw as { outsideSeen?: unknown }).outsideSeen === true ? { outsideSeen: true } : {}) : undefined);

export class MemorySessionStore implements SessionStore {
  #sessions = new Map<string, Message[]>();
  #states = new Map<string, SessionState>();
  save(id: string, messages: Message[], state?: SessionState): void { this.#sessions.set(id, structuredClone(messages)); if (state) this.#states.set(id, structuredClone(state)); }
  state(id: string): SessionState | undefined { const s = this.#states.get(id); return s ? structuredClone(s) : undefined; }
  load(id: string): Message[] | null { const m = this.#sessions.get(id); return m ? structuredClone(m) : null; }
}
