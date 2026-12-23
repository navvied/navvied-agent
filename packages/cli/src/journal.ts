import { writeAtomically } from "@navvied/engine";
import { readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { hideInItems, hideSecrets, type Message } from "@navvied/engine";
import type { EngineEvent, HistoryItem, SessionInfo } from "@navvied/protocol";

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;
export const PAGE_ITEMS = 200;
const PAGE_CHARS = 2_000_000;

export interface Page { from: number; items: HistoryItem[] }

export const pageOf = (all: readonly HistoryItem[], before: number = all.length, limit: number = PAGE_ITEMS): Page => {
  const end = Math.min(Math.max(0, before), all.length);
  let from = end, size = 0;
  while (from > 0 && end - from < limit) {
    const next = all[from - 1]!.text.length;
    if (from < end && size + next > PAGE_CHARS) break;
    size += next;
    from--;
  }
  return { from, items: all.slice(from, end) };
};

export const titleOf = (items: readonly HistoryItem[]): string => {
  const first = items.find((i) => i.k === "user");
  const line = first ? hideSecrets(first.text).replace(/\s+/g, " ").trim() : "";
  return line.length > 60 ? `${line.slice(0, 59)}…` : line || "Conversation";
};

export class Journal {
  #id: string | undefined;
  #items: HistoryItem[] = [];
  #said = "";
  #tools = new Set<string>();
  #dirty = false;

  constructor(private readonly dir: string, private readonly saved?: (id: string, items: readonly HistoryItem[]) => void, private readonly project?: () => string | undefined) {}

  record(e: EngineEvent): void {
    if (e.ev === "session" || e.ev === "loaded") { this.#flush(); this.#switch(e.id, e.ev === "loaded" ? e.items : undefined); return; }
    if (!this.#id) return;
    if (e.ev === "user") { this.#settle(); this.#push({ k: "user", text: e.text, ...(SAFE_ID.test(e.qid) ? { qid: e.qid } : {}), ...(e.from ? { from: e.from } : {}) }); this.#save(); }
    else if (e.ev === "summarized") { this.#settle(); this.#push({ k: "summary", text: "" }); this.#save(); }
    else if (e.ev === "text") this.#said += e.text;
    else if (e.ev === "tool" && e.status === "running" && !this.#tools.has(e.id)) { this.#tools.add(e.id); this.#settle(); this.#push({ k: "tool", text: e.name }); }
    else if (e.ev === "done") { this.#settle(); this.#save(); this.#tools.clear(); }
  }

  list(limit = 50, before = Number.POSITIVE_INFINITY): SessionInfo[] {
    let names: string[];
    try { names = readdirSync(this.dir); } catch { return []; }
    const found: SessionInfo[] = [];
    for (const name of names) {
      const id = /^([A-Za-z0-9_-]{1,80})\.json$/.exec(name)?.[1];
      if (!id) continue;
      try {
        const file = join(this.dir, name);
        const data = JSON.parse(readFileSync(file, "utf8")) as { items?: HistoryItem[]; project?: unknown };
        if (!Array.isArray(data.items) || !data.items.length) continue;
        found.push({ id, title: titleOf(data.items), updated: Math.round(statSync(file).mtimeMs), messages: data.items.length, ...(typeof data.project === "string" && data.project ? { project: data.project } : {}) });
      } catch { continue; }
    }
    return found.filter((f) => f.updated < before).sort((a, b) => b.updated - a.updated).slice(0, limit);
  }

  copy(id: string, newId: string): boolean {
    if (!SAFE_ID.test(id) || !SAFE_ID.test(newId)) return false;
    try {
      const data = JSON.parse(readFileSync(join(this.dir, `${id}.json`), "utf8")) as { items?: HistoryItem[]; project?: unknown };
      if (!Array.isArray(data.items)) return false;
      this.#write(newId, hideInItems(data.items), typeof data.project === "string" ? data.project : undefined);
      return true;
    } catch { return false; }
  }

  write(id: string, items: readonly HistoryItem[], project?: string): void {
    if (!SAFE_ID.test(id) || !items.length) return;
    try { this.#write(id, items, project); } catch { return; }
  }

  #write(id: string, items: readonly HistoryItem[], project?: string): void {
    writeAtomically(join(this.dir, `${id}.json`), JSON.stringify({ version: 1, ...(project ? { project } : {}), items }), { durable: false });
  }

  remove(id: string): void {
    if (!SAFE_ID.test(id)) return;
    if (this.#id === id) { this.#id = undefined; this.#items = []; this.#said = ""; this.#tools.clear(); this.#dirty = false; }
    try { rmSync(join(this.dir, `${id}.json`), { force: true }); } catch { return; }
  }

  items(id: string): HistoryItem[] | undefined {
    if (!SAFE_ID.test(id)) return undefined;
    try {
      const data = JSON.parse(readFileSync(join(this.dir, `${id}.json`), "utf8")) as { items?: HistoryItem[] };
      return Array.isArray(data.items) ? data.items : undefined;
    } catch { return undefined; }
  }

  page(id: string, before?: number, limit?: number): Page {
    return pageOf(this.items(id) ?? (this.#id === id ? this.#items : []), before, limit);
  }

  #switch(id: string, items: HistoryItem[] | undefined): void {
    if (!SAFE_ID.test(id)) { this.#id = undefined; return; }
    this.#id = id;
    this.#items = this.items(id) ?? items ?? [];
    this.#said = "";
    this.#tools.clear();
    this.#dirty = false;
  }

  #push(item: HistoryItem): void {
    this.#items.push(item);
    this.#dirty = true;
  }

  #settle(): void {
    const text = this.#said.trim();
    this.#said = "";
    if (text) this.#push({ k: "assistant", text });
  }

  #flush(): void { this.#settle(); this.#save(); }

  #save(): void {
    if (!this.#id || !this.#dirty) return;
    try {
      this.#write(this.#id, this.#items, this.project?.());
      this.#dirty = false;
      this.saved?.(this.#id, this.#items);
    } catch { return; }
  }
}

export function withQids(items: readonly HistoryItem[], kept: readonly HistoryItem[] | undefined): HistoryItem[] {
  const ids = (kept ?? []).filter((i) => i.k === "user" && i.qid);
  let at = 0;
  return items.map((i) => {
    if (i.k !== "user" || i.qid) return i;
    const found = ids.findIndex((k, n) => n >= at && k.text === i.text);
    if (found < 0) return i;
    at = found + 1;
    return { ...i, qid: ids[found]!.qid! };
  });
}

export const messagesOf = (items: readonly HistoryItem[]): Message[] =>
  items.flatMap((i): Message[] => (i.k === "user" ? [{ role: "user", content: i.text }] : i.k === "assistant" ? [{ role: "assistant", content: i.text }] : []));
