import { createHash } from "node:crypto";
import { MEMORY_KINDS, MEMORY_STATUSES, type MemoryKind, type MemoryOrigin, type MemoryStatus } from "@navvied/protocol";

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
  paths?: string[];
  proof?: string;
  author?: string;
  before?: MemoryStatus;
  retiredAt?: string;
}

export interface RecordFile {
  head: string;
  records: MemoryRecord[];
  readonly read: ReadonlyArray<{ text: string; was: MemoryRecord }>;
}

const STATUSES: readonly RecordStatus[] = [...MEMORY_STATUSES, "retired"];
const HEADING = /^## (.*)$/;
const FIELD = /^-\s*([a-z]+)\s*:\s*(.*?)\s*$/;
const AUTHORS: Readonly<Record<MemoryOrigin, string>> = { user: "the person", self: "navvied", web: "a web page", import: "imported" };
const AUTHORED: ReadonlyArray<readonly [string, MemoryOrigin]> = Object.entries(AUTHORS).map(([origin, author]) => [author, origin as MemoryOrigin]);

export const authorOf = (origin: MemoryOrigin, date: string): string => `${AUTHORS[origin]}, ${date}`;
export const originOf = (author: string | undefined): MemoryOrigin => AUTHORED.find(([name]) => author?.startsWith(name))?.[1] ?? "user";

const NEAR_TWIN = 0.85;

const words = (text: string): string => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");
const wordSet = (text: string): ReadonlySet<string> => new Set(text.split(" ").filter(Boolean));
const overlap = (x: ReadonlySet<string>, y: ReadonlySet<string>): number => {
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return n / Math.max(1, x.size + y.size - n);
};
const oneOf = <T extends string>(value: string | undefined, all: readonly T[], fallback: T): T => (all.includes(value as T) ? (value as T) : fallback);
const same = (a: MemoryRecord, b: MemoryRecord): boolean => JSON.stringify(a) === JSON.stringify(b);

export const RECORD_ID = /^[a-z0-9]{6}$/;
const ID_LENGTH = 6;
const derivedId = (title: string, body: string, position: number, taken: ReadonlySet<string>): string => {
  for (let salt = 0; ; salt++) { const id = createHash("sha256").update(`${position}\n${salt}\n${title}\n${body}`).digest("hex").slice(0, ID_LENGTH); if (!taken.has(id)) return id; }
};
const validId = (id: string | undefined, title: string, body: string): string => (id && RECORD_ID.test(id) ? id : derivedId(title, body, 0, new Set()));

function uniqueIds(records: MemoryRecord[]): MemoryRecord[] {
  const taken = new Set<string>();
  return records.map((r, position) => {
    const id = taken.has(r.id) ? derivedId(r.title, r.body, position + 1, new Set([...taken, ...records.map((x) => x.id)])) : r.id;
    taken.add(id);
    return id === r.id ? r : { ...r, id };
  });
}

export function parseRecord(block: string): MemoryRecord {
  const lines = block.split("\n");
  const title = HEADING.exec(lines[0]!.replace(/\r$/, ""))![1]!.trim();
  const fields = new Map<string, string>();
  let at = 1;
  for (; at < lines.length; at++) { const m = FIELD.exec(lines[at]!.replace(/\r$/, "")); if (!m) break; fields.set(m[1]!, m[2]!); }
  const listed = (name: string): string[] => (fields.get(name) ?? "").split(",").map((t) => t.trim()).filter(Boolean);
  const tags = listed("tags"), paths = listed("paths");
  const body = lines.slice(at).join("\n").trim();
  return {
    id: validId(fields.get("id"), title, body),
    title,
    body,
    kind: oneOf(fields.get("kind"), MEMORY_KINDS, "note"),
    tags,
    status: oneOf(fields.get("status"), STATUSES, "active"),
    ...(fields.get("evidence") ? { evidence: fields.get("evidence")! } : {}),
    ...(paths.length ? { paths } : {}),
    ...(fields.get("proof") ? { proof: fields.get("proof")! } : {}),
    ...(fields.get("author") ? { author: fields.get("author")! } : {}),
    ...(MEMORY_STATUSES.includes(fields.get("before") as MemoryStatus) ? { before: fields.get("before") as MemoryStatus } : {}),
    ...(fields.get("retired") ? { retiredAt: fields.get("retired")! } : {}),
  };
}

export const EVIDENCE_JOIN = "; ";
export const BROUGHT_IN = "brought in from this computer";
const BROUGHT_IN_BEFORE = /^imported from /;
const BROUGHT_IN_BEFORE_ANYWHERE = /imported from /;

export const settled = (r: MemoryRecord): MemoryRecord => {
  if (!r.evidence?.split(EVIDENCE_JOIN).some((e) => BROUGHT_IN_BEFORE.test(e))) return r;
  return { ...r, evidence: [...new Set(r.evidence.split(EVIDENCE_JOIN).map((e) => (BROUGHT_IN_BEFORE.test(e) ? BROUGHT_IN : e)))].join(EVIDENCE_JOIN) };
};

export const unsettled = (file: RecordFile): MemoryRecord | undefined => file.read.find((b) => settled(b.was) !== b.was)?.was;
export const mayBeUnsettled = (raw: string): boolean => BROUGHT_IN_BEFORE_ANYWHERE.test(raw);

export function recordBlocks(raw: string): { head: string; blocks: string[] } {
  const start = raw.search(/^## /m);
  return { head: start < 0 ? raw : raw.slice(0, start), blocks: start < 0 ? [] : raw.slice(start).split(/^(?=## )/m) };
}

export function parseRecords(raw: string): RecordFile {
  const { head, blocks } = recordBlocks(raw);
  const read = blocks.map((text) => ({ text, was: parseRecord(text) }));
  return { head, records: uniqueIds(read.map((r) => settled(r.was))), read };
}

export function recordText(r: MemoryRecord): string {
  const field = (name: string, value: string | undefined): string => (value ? `- ${name}: ${value}\n` : "");
  return `## ${r.title}\n${field("kind", r.kind)}${field("tags", r.tags.join(", "))}${field("evidence", r.evidence)}${field("paths", r.paths?.join(", "))}${field("proof", r.proof)}${field("author", r.author)}${field("status", r.status)}${field("before", r.before)}${field("retired", r.retiredAt)}${field("id", r.id)}\n${r.body}\n\n`;
}

export function printRecords(file: RecordFile): string {
  const byId = new Map<string, RecordFile["read"][number][]>();
  for (const b of file.read) byId.set(b.was.id, [...(byId.get(b.was.id) ?? []), b]);
  let out = file.head;
  for (const r of file.records) {
    const kept = byId.get(r.id)?.find((b) => b.was === r || same(b.was, r));
    const text = kept ? kept.text : recordText(r);
    if (!kept && out && !out.endsWith("\n\n")) out += out.endsWith("\n") ? "\n" : "\n\n";
    out += text;
  }
  return out;
}

const IN_PARAGRAPHS: ReadonlySet<RecordKind> = new Set(["soul", "skill"]);
const PARAGRAPH_BREAK = /\n\s*\n/;
export const LIST_ITEM = /^\s*(?:[-*+•·–—]|\d+[.)]|[a-z]\))\s+\S/i;
const LIST_MOST = 1;

const holdsSeveral = (body: string): boolean => PARAGRAPH_BREAK.test(body.trim()) || body.split("\n").filter((line) => LIST_ITEM.test(line)).length > LIST_MOST;

export function checkRecord(r: MemoryRecord): string | undefined {
  if (!r.title.trim()) return "A record needs a title: the fact in a few words.";
  if (!r.body.trim()) return "A record needs a body: the fact or the rule in plain sentences.";
  return originOf(r.author) === "user" || IN_PARAGRAPHS.has(r.kind) || !holdsSeveral(r.body) ? undefined : "Keep one fact per record: write the second fact as a record of its own.";
}

interface Worded { title: string; body: ReadonlySet<string> }
const worded = new WeakMap<MemoryRecord, Worded>();
function wordsOf(r: MemoryRecord): Worded {
  const known = worded.get(r);
  if (known) return known;
  const made = { title: words(r.title), body: wordSet(words(r.body)) };
  worded.set(r, made);
  return made;
}

export const twinOf = (r: MemoryRecord, have: readonly MemoryRecord[]): MemoryRecord | undefined => {
  const mine = wordsOf(r);
  return have.find((o) => { if (o.id === r.id || o.status === "retired") return false; const theirs = wordsOf(o); return theirs.title === mine.title || overlap(theirs.body, mine.body) >= NEAR_TWIN; });
};

const addsDetail = (was: string, now: string): boolean => { const had = new Set(words(was).split(" ")); return words(now).split(" ").some((w) => w !== "" && !had.has(w)); };

export function mergeTwin(kept: MemoryRecord, repeat: MemoryRecord): MemoryRecord {
  const keptTheirs = originOf(kept.author) === "user", repeatTheirs = originOf(repeat.author) === "user";
  const newer = repeatTheirs && !keptTheirs ? repeat.body !== kept.body : addsDetail(kept.body, repeat.body) && (repeatTheirs || !keptTheirs);
  const evidence = [...new Set([kept.evidence, repeat.evidence].flatMap((e) => e?.split(EVIDENCE_JOIN) ?? []))].join(EVIDENCE_JOIN);
  return { ...kept, ...(newer ? { title: repeat.title, body: repeat.body, status: repeat.status, ...(repeat.author ? { author: repeat.author } : {}) } : {}), tags: [...new Set([...kept.tags, ...repeat.tags])], ...(evidence ? { evidence } : {}) };
}

export function fromLines(entries: ReadonlyArray<{ id: string; date: string; text: string; origin: MemoryOrigin }>): MemoryRecord[] {
  return entries.map((e) => ({ id: validId(e.id, e.text, e.text), title: e.text, body: e.text, kind: "note", tags: [], status: "active", author: authorOf(e.origin, e.date) }));
}
