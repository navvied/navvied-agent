import { writeAtomically } from "./state-file.ts";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { HistoryItem } from "@navvied/protocol";
import type { Message, SessionStore, SessionSummary } from "./types.ts";

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;

export class FileSessionStore implements SessionStore {
  constructor(private readonly dir: string) {}

  private file(id: string): string {
    if (!SAFE_ID.test(id)) throw new Error("invalid session id");
    return join(this.dir, `${id}.json`);
  }

  save(id: string, messages: Message[]): void {
    writeAtomically(this.file(id), JSON.stringify({ version: 1, messages }), { durable: false });
  }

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
  const first = messages.find((m) => m.role === "user" && textOf(m).trim());
  const line = first ? textOf(first).replace(/\s+/g, " ").trim() : "";
  return line.length > 60 ? `${line.slice(0, 59)}…` : line || "Conversation";
}

export function historyOf(messages: Message[], most = 200): HistoryItem[] {
  const items: HistoryItem[] = [];
  for (const m of messages) {
    if (m.summary) { if (m.role === "user") items.push({ k: "summary", text: "" }); continue; }
    if (m.role === "user") { const t = textOf(m).trim(); if (t) items.push({ k: "user", text: t }); }
    else if (m.role === "assistant") {
      const t = textOf(m).trim();
      if (t) items.push({ k: "assistant", text: t });
      for (const c of m.toolCalls ?? []) items.push({ k: "tool", text: c.name });
    }
  }
  return items.slice(-most);
}

export class MemorySessionStore implements SessionStore {
  #sessions = new Map<string, Message[]>();
  save(id: string, messages: Message[]): void { this.#sessions.set(id, structuredClone(messages)); }
  load(id: string): Message[] | null { const m = this.#sessions.get(id); return m ? structuredClone(m) : null; }
}
