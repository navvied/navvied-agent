import { MEMORY_KINDS, MEMORY_STATUSES, type MemoryKind, type MemoryStatus } from "@navvied/protocol";

export type RecordKind = MemoryKind;
export type RecordStatus = MemoryStatus | "retired";

export interface MemoryRecord {
  id: string;
  title: string;
  body: string;
  kind: RecordKind;
  tags: string[];
  status: RecordStatus;
  evidence?: string;
  proof?: string;
  author?: string;
}

export interface RecordFile {
  head: string;
  records: MemoryRecord[];
  readonly read: ReadonlyArray<{ text: string; was: MemoryRecord }>;
}

const STATUSES: readonly RecordStatus[] = [...MEMORY_STATUSES, "retired"];
const HEADING = /^## (.*)$/;
const FIELD = /^-\s*([a-z]+)\s*:\s*(.*?)\s*$/;
const AUTHORS: Readonly<Record<"user" | "self" | "web", string>> = { user: "the person", self: "navvied", web: "a web page" };

const NEAR_TWIN = 0.85;

const words = (text: string): string => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");
const overlap = (a: string, b: string): number => {
  const x = new Set(a.split(" ").filter(Boolean)), y = new Set(b.split(" ").filter(Boolean));
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return n / Math.max(1, x.size + y.size - n);
};
const oneOf = <T extends string>(value: string | undefined, all: readonly T[], fallback: T): T => (all.includes(value as T) ? (value as T) : fallback);
const same = (a: MemoryRecord, b: MemoryRecord): boolean => JSON.stringify(a) === JSON.stringify(b);

function recordOf(block: string): MemoryRecord {
  const lines = block.split("\n");
  const title = HEADING.exec(lines[0]!.replace(/\r$/, ""))![1]!.trim();
  const fields = new Map<string, string>();
  let at = 1;
  for (; at < lines.length; at++) { const m = FIELD.exec(lines[at]!.replace(/\r$/, "")); if (!m) break; fields.set(m[1]!, m[2]!); }
  const tags = (fields.get("tags") ?? "").split(",").map((t) => t.trim()).filter(Boolean);
  return {
    id: fields.get("id") ?? "",
    title,
    body: lines.slice(at).join("\n").trim(),
    kind: oneOf(fields.get("kind"), MEMORY_KINDS, "note"),
    tags,
    status: oneOf(fields.get("status"), STATUSES, "active"),
    ...(fields.get("evidence") ? { evidence: fields.get("evidence")! } : {}),
    ...(fields.get("proof") ? { proof: fields.get("proof")! } : {}),
    ...(fields.get("author") ? { author: fields.get("author")! } : {}),
  };
}

export function parseRecords(raw: string): RecordFile {
  const start = raw.search(/^## /m);
  const head = start < 0 ? raw : raw.slice(0, start);
  const blocks = start < 0 ? [] : raw.slice(start).split(/^(?=## )/m);
  const read = blocks.map((text) => ({ text, was: recordOf(text) }));
  return { head, records: read.map((r) => r.was), read };
}

export function recordText(r: MemoryRecord): string {
  const field = (name: string, value: string | undefined): string => (value ? `- ${name}: ${value}\n` : "");
  return `## ${r.title}\n${field("kind", r.kind)}${field("tags", r.tags.join(", "))}${field("evidence", r.evidence)}${field("proof", r.proof)}${field("author", r.author)}${field("status", r.status)}${field("id", r.id)}\n${r.body}\n\n`;
}

export function printRecords(file: RecordFile): string {
  let out = file.head;
  for (const r of file.records) {
    const kept = file.read.find((b) => b.was.id === r.id && same(b.was, r));
    const text = kept ? kept.text : recordText(r);
    if (!kept && out && !out.endsWith("\n\n")) out += out.endsWith("\n") ? "\n" : "\n\n";
    out += text;
  }
  return out;
}

export function checkRecord(r: MemoryRecord, have: readonly MemoryRecord[]): string | undefined {
  if (!r.title.trim()) return "A record needs a title: the fact in a few words.";
  if (!r.body.trim()) return "A record needs a body: the fact or the rule in plain sentences.";
  return /\n\s*\n/.test(r.body.trim()) ? "Keep one fact per record: write the second fact as a record of its own." : undefined;
}

export const twinOf = (r: MemoryRecord, have: readonly MemoryRecord[]): MemoryRecord | undefined =>
  have.find((o) => o.id !== r.id && o.status !== "retired" && (words(o.title) === words(r.title) || overlap(words(o.body), words(r.body)) >= NEAR_TWIN));

export function fromLines(entries: ReadonlyArray<{ id: string; date: string; text: string; origin: "user" | "self" | "web" }>): MemoryRecord[] {
  return entries.map((e) => ({ id: e.id, title: e.text, body: e.text, kind: "note", tags: [], status: "active", author: `${AUTHORS[e.origin]}, ${e.date}` }));
}
