import { lockedChange, readState, writeAtomically, modeOf } from "./state-file.ts";
import { isNumber, isText, listOf, oneOf, optional, shaped } from "./state-shape.ts";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { MEMORY_SCOPES, type EngineEvent, type MemoryNote, type MemoryScope } from "@navvied/protocol";
import { fuse } from "./embeddings.ts";
import { clean, scanText } from "./text-scan.ts";
import { alike, terms } from "./text-match.ts";
import { checkRecord, fromLines, parseRecords, printRecords, twinOf, type MemoryRecord, type RecordFile, type RecordKind, type RecordStatus } from "./memory-records.ts";

export const MEMORY_FILE = "memory.md";
export const PROJECT_MEMORY = join(".navvied", MEMORY_FILE);
export const LOCAL_MEMORY = join(".navvied", "local", MEMORY_FILE);
export const PROMPT_MEMORY_BUDGET = 6_000;
const HEADER = "# What navvied remembers\n\n";

export interface MemoryPaths {
  user?: string;
  computer?: string;
  project: string;
  local?: string;
}

export type Scope = MemoryScope;
export type Origin = "user" | "self" | "web";
export type NoteSource = "message" | "file" | "web" | "tool";

export interface Entry { id: string; date: string; text: string; origin: Origin; line: string; marked: boolean }

const LINE = /^- (\d{4}-\d{2}-\d{2}): (.*?)(?:\s*<!--([a-z0-9]{4,12})(?: (self|web|user))?-->)?\s*$/;

export function parseEntries(raw: string): Entry[] {
  const out: Entry[] = [];
  for (const line of raw.split("\n")) {
    const m = LINE.exec(line.replace(/\r$/, ""));
    if (!m) continue;
    out.push({ id: m[3] ?? `h${createHash("sha1").update(`${m[1]}${m[2]}`).digest("hex").slice(0, 5)}`, date: m[1]!, text: m[2]!, origin: (m[4] as Origin | undefined) ?? "user", line, marked: m[3] !== undefined });
  }
  return out;
}

const label = (e: Entry): string => `${e.id}: ${e.text.length > 70 ? `${e.text.slice(0, 69)}…` : e.text}`;

const AUTHOR_ORIGIN: ReadonlyArray<readonly [string, Origin]> = [["a web page", "web"], ["navvied", "self"]];
const TITLE_MOST = 80;

const originOf = (r: MemoryRecord): Origin => AUTHOR_ORIGIN.find(([name]) => r.author?.startsWith(name))?.[1] ?? "user";
const dateOf = (r: MemoryRecord): string => /(\d{4}-\d{2}-\d{2})/.exec(r.author ?? "")?.[1] ?? "";
const authorOf = (origin: Origin, today: string): string => `${origin === "web" ? "a web page" : origin === "self" ? "navvied" : "the person"}, ${today}`;
const titleOf = (text: string): string => { const first = /^(.+?[.!?])(\s|$)/.exec(text)?.[1] ?? text; return first.length <= TITLE_MOST ? first : `${first.slice(0, TITLE_MOST - 1)}…`; };
const textOf = (r: MemoryRecord): string => (r.title === r.body || r.body.startsWith(r.title.replace(/…$/, "")) ? r.body : `${r.title}: ${r.body}`);
const entryOf = (r: MemoryRecord): Entry => ({ id: r.id, date: dateOf(r), text: textOf(r), origin: originOf(r), line: "", marked: true });

function recordFile(raw: string): RecordFile {
  if (/^## /m.test(raw)) {
    const file = parseRecords(raw);
    const records = file.records.flatMap((r) => {
      const lines = r.body.split("\n"), old = parseEntries(r.body), notes = new Set(old.map((e) => e.line));
      if (!old.length) return [r];
      return [{ ...r, body: lines.filter((l) => !notes.has(l)).join("\n").trim() }, ...fromLines(old)];
    });
    return { ...file, records };
  }
  const old = parseEntries(raw);
  const notes = new Set(old.map((e) => e.line));
  const kept = raw.split("\n").filter((l) => !notes.has(l)).join("\n").trimEnd();
  return { head: kept ? `${kept}\n\n` : HEADER, records: fromLines(old), read: [] };
}

const activeRecords = (raw: string): MemoryRecord[] => recordFile(raw).records.filter((r) => r.status === "active");
const activeEntries = (raw: string): Entry[] => activeRecords(raw).map(entryOf);
const liveRecords = (records: readonly MemoryRecord[]): LiveRecord[] => records.filter((r): r is LiveRecord => r.status !== "retired");

export function readNotes(file: string | undefined): string {
  if (!file) return "";
  try { return existsSync(file) ? readFileSync(file, "utf8") : ""; } catch { return ""; }
}

export interface Pending { id: string; scope: Scope; action: "add" | "replace" | "forget"; text: string; target?: string; origin: Origin; source: NoteSource; n?: number; at: number }
export interface RecordFields { title?: string; kind?: RecordKind; tags?: readonly string[]; evidence?: string; status?: RecordStatus }
export type MemoryOp = ({ action: "add"; scope: Scope; text: string } & RecordFields) | ({ action: "replace"; scope: Scope; target: string; text: string; to?: Scope } & RecordFields) | { action: "forget"; scope: Scope; target: string };
export interface MemoryWho { today: string; origin: Origin; stage?: boolean; source?: NoteSource; n?: number }

export const NOTES_PER_TURN = 5;
export const NOTES_BUDGET = 1_500;
export const SMALL_NOTES_PER_TURN = 3;
export const SMALL_NOTES_BUDGET = 600;
export const STANDING_BUDGET = 1_500;
export const SMALL_STANDING_BUDGET = 600;
const STANDING_KINDS: ReadonlySet<RecordKind> = new Set(["soul", "user", "instruction"]);

const fileOf = (paths: MemoryPaths, scope: Scope): string | undefined => paths[scope];
const files = (paths: MemoryPaths): string[] => MEMORY_SCOPES.flatMap((s) => fileOf(paths, s) ?? []);
const pendingFile = (file: string): string => file.replace(/\.md$/, "") + ".pending.json";
const useFile = (file: string): string => file.replace(/\.md$/, "") + ".use.json";
const PLACES: Readonly<Record<Scope, string>> = { user: "every project", computer: "every project on this computer", project: "this project", local: "this project, on this computer only" };
const HEADINGS: Readonly<Record<Scope, string>> = { user: "Notes you kept for every project", computer: "Notes you kept for this computer", project: "Notes you kept for this project", local: "Notes you kept for this project on this computer" };
const IGNORE_ALL = "*\n";
const PROOF_LENGTH = 12;
const EVIDENCE_FILE = /^([^\s:]+?)(?::(\d+))?$/;
const PROJECT_SCOPES: ReadonlySet<Scope> = new Set(["project", "local"]);

const projectRoot = (paths: MemoryPaths): string => resolve(dirname(paths.project), "..");

function proofOf(root: string, evidence: string | undefined): string | undefined {
  const m = evidence ? EVIDENCE_FILE.exec(evidence.trim()) : null;
  if (!m) return undefined;
  const file = resolve(root, m[1]!), inside = relative(root, file);
  if (!inside || inside.startsWith("..") || isAbsolute(inside)) return undefined;
  try {
    if (!existsSync(file)) return undefined;
    const content = readFileSync(file, "utf8");
    const line = m[2] ? content.split("\n")[Number(m[2]) - 1] : content;
    return line === undefined ? undefined : createHash("sha1").update(line).digest("hex").slice(0, PROOF_LENGTH);
  } catch { return undefined; }
}
const placeName = (scope: Scope): string => PLACES[scope];

function keptOutOfGit(file: string): void {
  const ignore = join(dirname(file), ".gitignore");
  if (!existsSync(ignore)) writeAtomically(ignore, IGNORE_ALL, { mode: "kept" });
}
const oneLine = (t: string): string => t.replace(/\s+/g, " ").trim();
const paragraphs = (t: string): string => t.split(/\n\s*\n/).map(oneLine).filter(Boolean).join("\n\n");
const isUses = (v: unknown): v is Record<string, number> => typeof v === "object" && v !== null && !Array.isArray(v) && Object.values(v).every((n) => typeof n === "number");
const usesOf = (file: string | undefined): Record<string, number> => (file ? readState<Record<string, number>>(useFile(file), isUses) ?? {} : {});

function countUse(file: string, ids: readonly string[]): void {
  if (!ids.length) return;
  try {
    lockedChange(useFile(file), () => {
      const uses = usesOf(file);
      for (const id of ids) uses[id] = (uses[id] ?? 0) + 1;
      writeAtomically(useFile(file), JSON.stringify(uses));
    });
  } catch { return; }
}

function replaceFile(file: string, was: string, next: string, backup: boolean): string | undefined {
  return lockedChange(file, () => {
    if ((existsSync(file) ? readFileSync(file, "utf8") : "") !== was) return "Error: the memory file changed while you were editing it. Try again.";
    if (backup && was) writeAtomically(`${file}.bak`, was, { mode: modeOf(file) ?? "kept" });
    writeAtomically(file, next, { mode: "kept" });
    return undefined;
  }, { mode: "kept" });
}


function newId(taken: Set<string>): string {
  for (;;) { const id = Math.random().toString(36).slice(2, 8).padEnd(6, "0"); if (!taken.has(id)) return id; }
}

function find(entries: Entry[], target: string): Entry | string {
  const t = target.trim();
  const byId = entries.find((e) => e.id === t);
  if (byId) return byId;
  const hits = entries.filter((e) => e.text.toLowerCase().includes(t.toLowerCase()) && t.length >= 2);
  if (hits.length === 1) return hits[0]!;
  if (hits.length > 1) return `Error: "${t}" matches ${hits.length} notes. Use the id of one: ${hits.slice(0, 4).map(label).join("; ")}.`;
  const asked = keywords(t);
  const ranked = entries.map((e) => [asked.size ? matched(asked, keywords(e.text)) / asked.size : 0, e] as const).sort((a, b) => b[0] - a[0]);
  if (ranked[0] && ranked[0][0] >= 0.6 && ranked[0][0] > (ranked[1]?.[0] ?? 0)) return ranked[0][1];
  const close = ranked.filter(([s]) => s >= 0.4).slice(0, 3);
  return `Error: no note matches "${t}".${close.length ? ` Closest: ${close.map(([, e]) => label(e)).join("; ")}.` : entries.length ? ` Ids: ${entries.slice(-4).map(label).join("; ")}.` : " Nothing is kept there yet."}`;
}

export function keep(paths: MemoryPaths, op: MemoryOp, who: MemoryWho): string {
  if (op.action === "replace" && op.to && op.to !== op.scope) return move(paths, op, op.to, who);
  const file = fileOf(paths, op.scope);
  if (!file) return `Error: there is no place for notes for ${placeName(op.scope)} here.`;
  let text = "";
  if (op.action !== "forget") {
    const found = scanText([op.text, op.title ?? "", ...(op.tags ?? [])].join("\n"));
    if (found.length) return `Error: not kept, the note has ${found.join(", ")}. A note is a plain fact about the person or the project.`;
    text = clean(paragraphs(op.text)).replace(/^\d{4}-\d{2}-\d{2}: +/, "");
    if (!text) return "Error: the note is empty.";
  }
  if (who.stage) return stage(file, op, text, who);
  try {
    const was = readNotes(file), records = recordFile(was);
    const mine = op.action === "add" ? undefined : find(liveRecords(records.records).map(entryOf), op.target);
    if (typeof mine === "string") return mine;
    const at = mine ? records.records.findIndex((r) => r.id === mine.id) : -1;
    const id = at >= 0 ? records.records[at]!.id : newId(new Set(records.records.map((r) => r.id)));
    const drafted = op.action === "forget" ? records.records[at]! : recordOf(op, text, id, at >= 0 ? records.records[at] : undefined, authorOf(who.origin, who.today));
    const proof = op.action !== "forget" && PROJECT_SCOPES.has(op.scope) ? proofOf(projectRoot(paths), drafted.evidence) : undefined;
    const { proof: _was, ...unproved } = drafted;
    const record: MemoryRecord = op.action === "forget" ? drafted : proof ? { ...unproved, proof } : unproved;
    if (op.action !== "forget") {
      const refused = checkRecord(record, records.records);
      if (refused) return `Error: not kept. ${refused}`;
      const twin = twinOf(record, records.records);
      if (twin) return `That is already remembered (${label(entryOf(twin))}). To change it, use replace with target ${twin.id}.`;
    }
    const next = { ...records, records: op.action === "forget" ? records.records.filter((_, i) => i !== at) : at >= 0 ? records.records.map((r, i) => (i === at ? record : r)) : [...records.records, record] };
    const failed = replaceFile(file, was, printRecords(next), op.action !== "add");
    if (failed) return failed;
    if (op.scope === "local") keptOutOfGit(file);
    if (op.action === "forget") return `Forgot for ${placeName(op.scope)}: ${mine!.text}`;
    return `${op.action === "add" ? "Remembered" : "Replaced"} for ${placeName(op.scope)} (id ${id}): ${text}`;
  } catch (e) { return `Error: could not write the note: ${e instanceof Error ? e.message : String(e)}`; }
}

function move(paths: MemoryPaths, op: Extract<MemoryOp, { action: "replace" }>, to: Scope, who: MemoryWho): string {
  const was = liveRecords(recordFile(readNotes(fileOf(paths, op.scope))).records).find((r) => r.id === op.target);
  if (!was) return `Error: no note with id ${op.target} for ${placeName(op.scope)}.`;
  const added = keep(paths, { action: "add", scope: to, text: op.text, title: op.title ?? was.title, kind: op.kind ?? was.kind, tags: op.tags ?? was.tags, ...(op.evidence ?? was.evidence ? { evidence: op.evidence ?? was.evidence } : {}), ...(op.status ? { status: op.status } : {}) }, who);
  if (!added.startsWith("Remembered")) return added;
  const left = keep(paths, { action: "forget", scope: op.scope, target: was.id }, who);
  return left.startsWith("Forgot") ? `Moved to ${placeName(to)}: ${op.text}` : `${added}. ${left}`;
}

function recordOf(op: Exclude<MemoryOp, { action: "forget" }>, text: string, id: string, was: MemoryRecord | undefined, author: string): MemoryRecord {
  const title = op.title && oneLine(op.title) ? clean(oneLine(op.title)) : titleOf(text);
  const tags = op.tags ? [...new Set(op.tags.map((t) => clean(oneLine(t))).filter(Boolean))] : was?.tags ?? [];
  const evidence = op.evidence && oneLine(op.evidence) ? clean(oneLine(op.evidence)) : was?.evidence;
  return { id, title, body: text, kind: op.kind ?? was?.kind ?? "note", tags, status: op.status ?? "active", author, ...(evidence ? { evidence } : {}) };
}

function stage(file: string, op: MemoryOp, text: string, who: MemoryWho): string {
  try {
    lockedChange(pendingFile(file), () => {
    const list = pendingOf(file);
    list.push({ id: `p${Math.random().toString(36).slice(2, 7)}`, scope: op.scope, action: op.action, text, ...("target" in op ? { target: op.target } : {}), origin: who.origin, source: who.source ?? (who.origin === "web" ? "web" : "tool"), ...(who.n ? { n: who.n } : {}), at: Date.now() });
    writeAtomically(pendingFile(file), JSON.stringify(list.slice(-50)));
    });
    return `Not kept yet: the person is asked first (${op.action}: ${text || ("target" in op ? op.target : "")}).`;
  } catch (e) { return `Error: could not stage the note: ${e instanceof Error ? e.message : String(e)}`; }
}

const takePending = (file: string, id: string): Pending | undefined =>
  lockedChange(pendingFile(file), () => {
    const list = pendingOf(file), found = list.find((x) => x.id === id);
    if (found) writeAtomically(pendingFile(file), JSON.stringify(list.filter((x) => x !== found)));
    return found;
  });

function pendingOf(file: string): Pending[] {
  return readState<Pending[]>(pendingFile(file), isPendingList) ?? [];
}

const isPendingList = listOf(shaped({ id: isText, scope: oneOf(...MEMORY_SCOPES), action: oneOf("add", "replace", "forget"), text: isText, target: optional(isText), origin: oneOf("user", "self", "web"), source: optional(oneOf("message", "file", "web", "tool")), n: optional(isNumber), at: isNumber }));

export const pendingNotes = (paths: MemoryPaths): Pending[] => files(paths).flatMap(pendingOf);

export const pendingEvent = (paths: MemoryPaths): Extract<EngineEvent, { ev: "memory.pending" }> => {
  const items = pendingNotes(paths).map(({ id, scope, action, text, target, origin, source, n, at }) => ({ id, scope, action, text, ...(target ? { target } : {}), origin, source: source ?? (origin === "web" ? "web" as const : "tool" as const), ...(n ? { n } : {}), at }));
  return { ev: "memory.pending", count: items.length, items };
};

export function resolvePending(paths: MemoryPaths, id: string, accept: boolean, today: string): string {
  for (const file of files(paths)) {
    let p: Pending | undefined;
    try { p = takePending(file, id); } catch (e) { return `Error: could not change what is waiting: ${e instanceof Error ? e.message : String(e)}`; }
    if (!p) continue;
    if (!accept) return "Dropped.";
    return keep(paths, p.action === "add" ? { action: "add", scope: p.scope, text: p.text } : p.action === "replace" ? { action: "replace", scope: p.scope, target: p.target ?? "", text: p.text } : { action: "forget", scope: p.scope, target: p.target ?? "" }, { today, origin: p.origin });
  }
  return `Error: nothing waiting with id ${id}.`;
}

const plainText = (e: Entry): string => {
  const found = scanText(e.text);
  return found.length ? `[hidden: ${found[0]}; ask the person to check the notes file]` : clean(e.text);
};
const noteText = (e: Entry): string => `${plainText(e)}${e.origin === "web" && !scanText(e.text).length ? " (from a web page)" : ""}`;
const shown = (e: Entry): string => `- ${e.date}: ${noteText(e)}`;

const keywords = (t: string): Set<string> => new Set(terms(t).filter((w) => w.length >= 2));
const matched = (asked: ReadonlySet<string>, note: ReadonlySet<string>): number => [...asked].filter((a) => [...note].some((w) => alike(a, w))).length;

export const noteTexts = (paths: MemoryPaths): string[] => MEMORY_SCOPES.flatMap((s) => activeEntries(readNotes(fileOf(paths, s))).map((e) => e.text));

type LiveRecord = MemoryRecord & { status: MemoryNote["status"] };

const itemOf = (r: LiveRecord, scope: Scope, uses: Record<string, number>): MemoryNote => {
  const e = entryOf(r);
  return { id: r.id, scope, date: e.date, text: plainText(e), origin: e.origin, title: clean(r.title), body: clean(r.body), kind: r.kind, tags: r.tags, ...(r.evidence ? { evidence: clean(r.evidence) } : {}), ...(r.author ? { author: r.author } : {}), status: r.status, uses: uses[r.id] ?? 0 };
};

export const noteItems = (paths: MemoryPaths, scope?: Scope): MemoryNote[] =>
  MEMORY_SCOPES.filter((s) => !scope || s === scope).flatMap((s) => {
    const file = fileOf(paths, s), uses = usesOf(file);
    return liveRecords(recordFile(readNotes(file)).records).map((r) => itemOf(r, s, uses));
  });

export function listNotes(paths: MemoryPaths, scope?: Scope): string {
  const rows = MEMORY_SCOPES.filter((s) => !scope || s === scope).flatMap((s) => activeEntries(readNotes(fileOf(paths, s))).map((e) => `- ${e.id} (${placeName(s)}, ${e.date}): ${noteText(e)}`));
  return rows.length ? rows.join("\n") : "No notes are kept yet.";
}

export function memoryText(paths: MemoryPaths, request?: string, meaning?: ReadonlyMap<string, number>, small = false): string | undefined {
  const parts = MEMORY_SCOPES.map((s) => [HEADINGS[s], fileOf(paths, s)] as const);
  if (request !== undefined) return relevantText(paths, request, meaning, small);
  const blocks = parts.flatMap(([title, file]) => {
    const rows = activeEntries(readNotes(file)).map((e) => ({ id: e.id, row: shown(e) }));
    if (!file || !rows.length) return [];
    const kept: typeof rows = [];
    let used = 0;
    for (const r of [...rows].reverse()) { if (used + r.row.length > PROMPT_MEMORY_BUDGET && kept.length) break; kept.unshift(r); used += r.row.length + 1; }
    countUse(file, kept.map((r) => r.id));
    return [`# ${title}\n${kept.map((r) => r.row).join("\n")}${kept.length < rows.length ? `\n(${rows.length - kept.length} older notes are not shown)` : ""}`];
  });
  return blocks.length ? blocks.join("\n\n") : undefined;
}

interface Candidate { title: string; file: string; scope: Scope; record: MemoryRecord; entry: Entry; standing: boolean; words: number; like?: number; at: number }
interface Chosen extends Candidate { row: string }

function fitting(ranked: readonly Candidate[], budget: number, most: number, fresh: (n: Candidate) => boolean): Chosen[] {
  const chosen: Chosen[] = [];
  let used = 0;
  for (const n of ranked) {
    if (chosen.length >= most) break;
    if (!fresh(n)) continue;
    const row = shown(n.entry);
    if (used + row.length > budget && chosen.length) break;
    if (used + row.length > budget) continue;
    chosen.push({ ...n, row });
    used += row.length + 1;
  }
  return chosen;
}

function markStale(file: string, id: string): void {
  try {
    const was = readNotes(file), records = recordFile(was);
    replaceFile(file, was, printRecords({ ...records, records: records.records.map((r) => (r.id === id ? { ...r, status: "stale" as const } : r)) }), false);
  } catch { return; }
}

const staleLine = (r: MemoryRecord): string => `Out of date: "${clean(r.title)}" (${clean(r.evidence ?? "")} changed since it was noted). Check it, then replace or forget it.`;

function relevantText(paths: MemoryPaths, request: string, meaning: ReadonlyMap<string, number> | undefined, small: boolean): string | undefined {
  const asked = keywords(request), root = projectRoot(paths);
  const parts = MEMORY_SCOPES.map((s) => [HEADINGS[s], fileOf(paths, s), s] as const);
  const all: Candidate[] = parts.flatMap(([title, file, scope]) => (file ? activeRecords(readNotes(file)).map((record, at) => { const entry = entryOf(record); return { title, file, scope, record, entry, standing: STANDING_KINDS.has(record.kind), words: matched(asked, keywords(entry.text)), like: meaning?.get(entry.text), at }; }) : []));
  if (!all.length) return undefined;
  const stale: Candidate[] = [];
  const fresh = (n: Candidate): boolean => {
    if (!n.record.proof || !PROJECT_SCOPES.has(n.scope) || proofOf(root, n.record.evidence) === n.record.proof) return true;
    stale.push(n);
    markStale(n.file, n.record.id);
    return false;
  };
  const standing = fitting(all.filter((n) => n.standing).reverse(), small ? SMALL_STANDING_BUDGET : STANDING_BUDGET, Infinity, fresh);
  const rest = all.filter((n) => !n.standing);
  const ids = (xs: readonly Candidate[]): string[] => xs.map((x) => String(all.indexOf(x)));
  const fused = fuse([ids(rest.filter((n) => n.words > 0).sort((a, b) => b.words - a.words || b.at - a.at)), ids(rest.filter((n) => n.like !== undefined).sort((a, b) => b.like! - a.like!))]);
  const score = (n: Candidate): number => fused.get(String(all.indexOf(n))) ?? 0;
  const relevant = fitting([...rest].sort((a, b) => score(b) - score(a) || b.at - a.at), small ? SMALL_NOTES_BUDGET : NOTES_BUDGET, small ? SMALL_NOTES_PER_TURN : NOTES_PER_TURN, fresh);
  const chosen = [...standing, ...relevant];
  for (const [, file] of parts) if (file) countUse(file, chosen.filter((n) => n.file === file).map((n) => n.entry.id));
  const blocks = parts.flatMap(([title]) => {
    const mine = chosen.filter((n) => n.title === title).sort((a, b) => a.at - b.at);
    return mine.length ? [`# ${title}\n${mine.map((n) => n.row).join("\n")}`] : [];
  });
  const left = rest.length - relevant.length - stale.filter((n) => !n.standing).length;
  const more = left ? `(${left} more notes: Remember with action list shows them)` : "";
  return [blocks.join("\n\n"), ...stale.map((n) => staleLine(n.record)), more].filter(Boolean).join("\n") || undefined;
}

export const sharedRecords = (file: string): MemoryRecord[] => liveRecords(recordFile(readNotes(file)).records);

export function applyShared(file: string, upserts: readonly MemoryRecord[], removed: readonly string[]): void {
  lockedChange(file, () => {
    const was = readNotes(file), records = recordFile(was);
    const gone = new Set(removed), changed = new Map(upserts.map((r) => [r.id, r]));
    const kept = records.records.filter((r) => !gone.has(r.id)).map((r) => changed.get(r.id) ?? r);
    const added = upserts.filter((r) => !records.records.some((o) => o.id === r.id));
    writeAtomically(file, printRecords({ ...records, records: [...kept, ...added] }), { mode: "kept" });
  }, { mode: "kept" });
}

export const memoryFolder = (project: string): string => join(project, ".navvied");
