import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, type Dirent } from "node:fs";
import { join, relative } from "node:path";
import { carriedStepOf, type HistoryItem, type HistoryStep } from "@navvied/protocol";
import { within, type Refused } from "./instructions.ts";

export type SessionFormat = "tree-content" | "tree-parts" | "rollout" | "chat-log" | "part-store";
export interface SessionPart { format: SessionFormat; root: string }
export interface SessionRef { id: string; file: string; key: string; updated: number; inner?: string }
export interface ForeignSession { title?: string; project?: string; updated: number; items: HistoryItem[] }
type Read = Omit<ForeignSession, "updated"> & { updated?: number };

export const OUT_OF_ITS_FOLDER = "it is a link out of the program's own folder";
export const TOO_LARGE = "it is too large to bring in";
const MOST_FILE_BYTES = 64 * 1024 * 1024;
const ID_PREFIX = "imported-";
const ID_HASH_CHARS = 32;
const ANY = "*";
const COMMAND_WRAPPER = /^\s*<(?:local-)?command-/;
const INJECTED = /^\s*</;
const ROLLOUT_INDEX = "session_index.jsonl";
const NOT_REPLIES: ReadonlySet<string> = new Set(["info", "error", "warning"]);

const LAYOUTS: Readonly<Record<SessionFormat, { under: readonly string[]; file: RegExp }>> = {
  "tree-content": { under: ["projects", ANY], file: /^[^.].*\.jsonl$/ },
  "tree-parts": { under: ["projects", ANY, "chats"], file: /^(?!.*\.ledger\.jsonl$)[^.].*\.jsonl$/ },
  rollout: { under: ["sessions", ANY, ANY, ANY], file: /^rollout-.+\.jsonl$/ },
  "chat-log": { under: ["tmp", ANY, "chats"], file: /^session-.+\.jsonl?$/ },
  "part-store": { under: [], file: /^[^.].*\.db$/ },
};

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {});
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const timeOf = (v: unknown): number | undefined => { const n = typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) : NaN; return Number.isFinite(n) ? n : undefined; };
const folderName = (path: unknown): string | undefined => str(path)?.split(/[\\/]/).filter(Boolean).pop();
const parsed = (text: string): unknown => { try { return JSON.parse(text); } catch { return undefined; } };
const lines = (raw: string): Rec[] => raw.split("\n").flatMap((l) => { const v = l.trim() ? parsed(l) : undefined; return v && typeof v === "object" ? [rec(v)] : []; });
const lastOf = <T>(found: readonly (T | undefined)[]): T | undefined => found.filter((v) => v !== undefined).at(-1);

const textOf = (v: unknown): string => {
  if (typeof v === "string") return v;
  return list(v).map((b) => (typeof b === "string" ? b : rec(b).thought === true || rec(b).type === "thinking" || rec(b).type === "reasoning" ? "" : str(rec(b).text) ?? "")).filter(Boolean).join("\n");
};
const outputOf = (v: unknown): string => (typeof v === "string" ? v : Array.isArray(v) ? textOf(v) : v === undefined ? "" : JSON.stringify(v));

export const importedId = (format: SessionFormat, key: string): string => `${ID_PREFIX}${createHash("sha256").update(`${format}\n${key}`).digest("hex").slice(0, ID_HASH_CHARS)}`;

class Steps {
  readonly #items: HistoryItem[] = [];
  readonly #calls = new Map<string, HistoryItem>();

  user(text: string): void { const t = text.trim(); if (t) this.#items.push({ k: "user", text: t }); }

  said(text: string): void {
    const t = text.trim();
    if (!t) return;
    const last = this.#items.at(-1);
    if (last?.k === "assistant") last.text = `${last.text}\n\n${t}`;
    else this.#items.push({ k: "assistant", text: t });
  }

  call(id: string | undefined, name: string | undefined, input: unknown): void {
    const item: HistoryItem = { k: "tool", text: name ?? "tool", step: { status: "done", ...(input !== undefined ? { input } : {}) } };
    this.#items.push(item);
    if (id) this.#calls.set(id, item);
  }

  result(id: string | undefined, output: string, failed: boolean): void {
    const item = id ? this.#calls.get(id) : undefined;
    if (!item) return;
    item.step = { ...item.step, output, ...(failed ? { status: "error" as const } : {}) };
  }

  done(): HistoryItem[] {
    return this.#items.map((i) => (i.step ? { ...i, step: carriedStepOf(i.step) as HistoryStep } : i));
  }
}

function threadOf(records: readonly Rec[], isTurn: (r: Rec) => boolean): Rec[] {
  const byId = new Map(records.flatMap((r) => (str(r.uuid) ? [[r.uuid as string, r] as const] : [])));
  const thread: Rec[] = [];
  const seen = new Set<string>();
  for (let at = records.findLast((r) => isTurn(r) && r.isSidechain !== true); at && !seen.has(String(at.uuid)); at = byId.get(String(at.parentUuid))) {
    seen.add(String(at.uuid));
    thread.push(at);
  }
  return thread.reverse();
}

const ended = (records: readonly Rec[], field = "timestamp"): number | undefined => lastOf(records.map((r) => timeOf(r[field])));

function treeContent(raw: string): Read | undefined {
  const records = lines(raw);
  const title = lastOf(records.map((r) => (r.type === "ai-title" ? str(r.aiTitle) : undefined))) ?? lastOf(records.map((r) => (r.type === "summary" ? str(r.summary) : undefined)));
  const thread = threadOf(records, (r) => r.type === "user" || r.type === "assistant").filter((r) => r.isMeta !== true && r.isSidechain !== true);
  const steps = new Steps();
  for (const r of thread) {
    const content = rec(r.message).content;
    if (r.type === "assistant") {
      if (typeof content === "string") steps.said(content);
      for (const b of list(content).map(rec)) {
        if (b.type === "text") steps.said(textOf([b]));
        else if (b.type === "tool_use") steps.call(str(b.id), str(b.name), b.input);
      }
      continue;
    }
    for (const b of list(content).map(rec)) if (b.type === "tool_result") steps.result(str(b.tool_use_id), outputOf(b.content), b.is_error === true);
    const said = typeof content === "string" ? content : list(content).map(rec).filter((b) => b.type === "text").map((b) => textOf([b])).join("\n");
    if (!COMMAND_WRAPPER.test(said)) steps.user(said);
  }
  return finished(steps, title, folderName(thread.find((r) => str(r.cwd))?.cwd), ended(thread));
}

function treeParts(raw: string): Read | undefined {
  const records = lines(raw);
  const title = lastOf(records.map((r) => (r.type === "system" && r.subtype === "custom_title" ? str(rec(r.systemPayload).customTitle) : undefined)));
  const thread = threadOf(records, (r) => r.type === "user" || r.type === "assistant" || r.type === "tool_result");
  const steps = new Steps();
  for (const r of thread) {
    const parts = list(rec(r.message).parts).map(rec);
    if (r.type === "user" && r.subtype === undefined) steps.user(textOf(parts));
    if (r.type === "assistant") for (const p of parts) {
      if (p.functionCall) { const c = rec(p.functionCall); steps.call(str(c.id), str(c.name), c.args); } else steps.said(textOf([p]));
    }
    if (r.type === "tool_result") for (const p of parts) {
      const f = rec(p.functionResponse), answer = rec(f.response);
      if (p.functionResponse) steps.result(str(f.id), outputOf(answer.output ?? answer.error ?? f.response), rec(r.toolCallResult).status === "error" || answer.error !== undefined);
    }
  }
  return finished(steps, title, folderName(thread.find((r) => str(r.cwd))?.cwd), ended(thread));
}

const rolloutTitles = (root: string): Map<string, string> => {
  const titles = new Map<string, string>();
  const file = within(join(root, ROLLOUT_INDEX), [root]);
  if (!file) return titles;
  for (const r of lines(readText(file) ?? "")) { const id = str(r.id), name = str(r.thread_name); if (id && name) titles.set(id, name); }
  return titles;
};

function rollout(raw: string, root: string): Read | undefined {
  const records = lines(raw);
  const meta = rec(records.find((r) => r.type === "session_meta")?.payload);
  const told = records.some((r) => r.type === "event_msg" && rec(r.payload).type === "user_message");
  const steps = new Steps();
  for (const r of records) {
    const p = rec(r.payload);
    if (r.type === "event_msg" && p.type === "user_message") { steps.user(textOf(p.message)); continue; }
    if (r.type !== "response_item") continue;
    if (p.type === "message" && p.role === "assistant") steps.said(textOf(p.content));
    else if (p.type === "message" && p.role === "user" && !told) { const t = textOf(p.content); if (!INJECTED.test(t)) steps.user(t); }
    else if (p.type === "function_call") steps.call(str(p.call_id), str(p.name), typeof p.arguments === "string" ? parsed(p.arguments) ?? p.arguments : p.arguments);
    else if (p.type === "custom_tool_call") steps.call(str(p.call_id), str(p.name), p.input);
    else if (p.type === "local_shell_call") steps.call(str(p.call_id), "shell", p.action);
    else if (p.type === "function_call_output" || p.type === "custom_tool_call_output") steps.result(str(p.call_id), outputOf(p.output), false);
  }
  const id = str(meta.id);
  return finished(steps, id ? rolloutTitles(root).get(id) : undefined, folderName(meta.cwd), ended(records));
}

function chatLog(raw: string, file: string): Read | undefined {
  let meta: Rec = {}, messages: Rec[] = [];
  const keep = (m: Rec): void => { const at = messages.findIndex((x) => x.id === m.id); if (at >= 0) messages[at] = m; else messages.push(m); };
  if (file.endsWith(".json")) { meta = rec(parsed(raw)); messages = list(meta.messages).map(rec); }
  else for (const r of lines(raw)) {
    if (str(r.$rewindTo)) { const at = messages.findIndex((m) => m.id === r.$rewindTo); if (at >= 0) messages = messages.slice(0, at); }
    else if (r.$set || r.$patch) { const { messages: all, ...rest } = rec(r.$set ?? r.$patch); if (Array.isArray(all)) messages = all.map(rec); meta = { ...meta, ...rest }; }
    else if (str(r.id) && str(r.type)) keep(r);
    else if (str(r.sessionId)) meta = { ...meta, ...r };
  }
  const steps = new Steps();
  for (const m of messages) {
    if (m.type === "user") { if (!list(m.content).some((p) => rec(p).functionResponse)) steps.user(textOf(m.content)); continue; }
    if (NOT_REPLIES.has(String(m.type))) continue;
    steps.said(textOf(m.content));
    for (const c of list(m.toolCalls).map(rec)) {
      steps.call(str(c.id), str(c.name), c.args);
      const answer = rec(rec(list(c.result).map(rec).find((x) => x.functionResponse)?.functionResponse).response);
      steps.result(str(c.id), outputOf(answer.output ?? answer.error ?? (Object.keys(answer).length ? answer : c.resultDisplay)), c.status === "error" || answer.error !== undefined);
    }
  }
  return finished(steps, str(meta.summary), undefined, ended(messages) ?? timeOf(meta.lastUpdated));
}

interface StoreSession { id: string; title?: string; directory?: string; updated?: number }
type Rows = (sql: string, ...args: string[]) => Rec[];

const storeShape = (rows: Rows): "parts" | "messages" | undefined => {
  const tables = new Set(rows("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => String(r.name)));
  return tables.has("session_v2") && tables.has("session_message") ? "messages" : tables.has("session") && tables.has("message") && tables.has("part") ? "parts" : undefined;
};

function withStore<T>(file: string, use: (rows: Rows) => T, otherwise: T): T {
  let db: Database | undefined;
  try {
    db = new Database(file, { readonly: true });
    const open = db;
    return use((sql, ...args) => open.query(sql).all(...args) as Rec[]);
  } catch { return otherwise; } finally { db?.close(); }
}

const storeSessions = (file: string): StoreSession[] => withStore(file, (rows) => {
  const shape = storeShape(rows);
  if (!shape) return [];
  const table = shape === "messages" ? "session_v2" : "session";
  return rows(`SELECT id, title, directory, time_updated FROM ${table} WHERE parent_id IS NULL ORDER BY time_updated DESC`).map((r) => ({ id: String(r.id), ...(str(r.title) ? { title: r.title as string } : {}), ...(str(r.directory) ? { directory: r.directory as string } : {}), ...(timeOf(r.time_updated) ? { updated: timeOf(r.time_updated) as number } : {}) }));
}, []);

const grouped = (parts: readonly Rec[]): Map<string, Rec[]> => {
  const by = new Map<string, Rec[]>();
  for (const p of parts) { const id = String(p.message_id); by.set(id, [...(by.get(id) ?? []), rec(parsed(String(p.data)))]); }
  return by;
};

function storeSteps(steps: Steps, role: unknown, parts: readonly Rec[]): void {
  for (const p of parts) {
    if (p.type === "text" && p.synthetic !== true) { if (role === "user") steps.user(textOf([p])); else steps.said(textOf([p])); }
    if (p.type !== "tool") continue;
    const state = rec(p.state), id = str(p.callID) ?? str(p.id);
    steps.call(id, str(p.tool) ?? str(p.name), state.input);
    steps.result(id, outputOf(state.output ?? (Array.isArray(state.content) ? textOf(state.content) : undefined) ?? state.error), state.status === "error");
  }
}

function partStore(file: string, session: StoreSession): Read | undefined {
  const steps = new Steps();
  const read = withStore(file, (rows) => {
    const shape = storeShape(rows);
    if (shape === "parts") {
      const parts = grouped(rows("SELECT message_id, data FROM part WHERE session_id = ? ORDER BY id", session.id));
      for (const m of rows("SELECT id, data FROM message WHERE session_id = ? ORDER BY time_created, id", session.id)) storeSteps(steps, rec(parsed(String(m.data))).role, parts.get(String(m.id)) ?? []);
      return true;
    }
    if (shape !== "messages") return false;
    const parts = grouped(rows("SELECT message_id, data FROM session_part WHERE session_id = ? ORDER BY ordinal", session.id));
    for (const m of rows("SELECT id, type, data FROM session_message WHERE session_id = ? ORDER BY seq", session.id)) {
      const data = rec(parsed(String(m.data)));
      if (m.type === "user") steps.user(textOf(data.text));
      else storeSteps(steps, m.type, [...(parts.get(String(m.id)) ?? []), ...list(data.content).map(rec)]);
    }
    return true;
  }, false);
  return read ? finished(steps, session.title, folderName(session.directory), session.updated) : undefined;
}

const finished = (steps: Steps, title: string | undefined, project: string | undefined, updated: number | undefined): Read | undefined => {
  const items = steps.done();
  if (!items.some((i) => i.k === "user")) return undefined;
  return { items, ...(updated !== undefined ? { updated } : {}), ...(title ? { title: title.replace(/\s+/g, " ").trim() } : {}), ...(project ? { project } : {}) };
};

const readText = (file: string): string | undefined => { try { return readFileSync(file, "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n"); } catch { return undefined; } };
const entries = (dir: string): Dirent[] => { try { return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { return []; } };
const isDirectory = (path: string): boolean => { try { return statSync(path).isDirectory(); } catch { return false; } };

const candidates = (dir: string, under: readonly string[], file: RegExp): string[] => {
  const [step, ...rest] = under;
  if (step === undefined) return entries(dir).filter((e) => (e.isFile() || e.isSymbolicLink()) && file.test(e.name)).map((e) => join(dir, e.name));
  const next = step === ANY ? entries(dir).filter((e) => !e.name.startsWith(".")).map((e) => join(dir, e.name)) : [join(dir, step)];
  return next.filter(isDirectory).flatMap((d) => candidates(d, rest, file));
};

const keyOf = (root: string, file: string): string => relative(root, file).replace(/\\/g, "/");

function admitted(root: string, file: string, notRead: Refused[]): { real: string; updated: number } | undefined {
  const real = within(file, [root]);
  if (!real) { notRead.push({ file, why: OUT_OF_ITS_FOLDER }); return undefined; }
  try {
    const info = statSync(real);
    if (info.size > MOST_FILE_BYTES) { notRead.push({ file, why: TOO_LARGE }); return undefined; }
    return { real, updated: Math.round(info.mtimeMs) };
  } catch { return undefined; }
}

export function listSessions(part: SessionPart, notRead: Refused[] = []): SessionRef[] {
  const layout = LAYOUTS[part.format];
  return candidates(part.root, layout.under, layout.file).flatMap((file): SessionRef[] => {
    const ok = admitted(part.root, file, notRead);
    if (!ok) return [];
    const key = keyOf(part.root, file);
    if (part.format !== "part-store") return [{ id: importedId(part.format, key), file: ok.real, key, updated: ok.updated }];
    return storeSessions(ok.real).map((s) => ({ id: importedId(part.format, `${key}#${s.id}`), file: ok.real, key: `${key}#${s.id}`, updated: s.updated ?? ok.updated, inner: s.id }));
  }).sort((a, b) => b.updated - a.updated);
}

export function readSession(part: SessionPart, ref: SessionRef): ForeignSession | undefined {
  const ok = admitted(part.root, ref.file, []);
  if (!ok) return undefined;
  const read = part.format === "part-store" ? storedSession(ok.real, ref.inner) : textSession(part, ok.real);
  return read && { ...read, updated: read.updated ?? ok.updated };
}

const storedSession = (file: string, inner: string | undefined): Read | undefined => { const s = storeSessions(file).find((x) => x.id === inner); return s ? partStore(file, s) : undefined; };

function textSession(part: SessionPart, file: string): Read | undefined {
  const raw = readText(file);
  if (raw === undefined) return undefined;
  return part.format === "tree-content" ? treeContent(raw) : part.format === "tree-parts" ? treeParts(raw) : part.format === "rollout" ? rollout(raw, part.root) : chatLog(raw, file);
}
