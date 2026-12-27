import { lockedChange, readState, writeAllAtomically, writeAtomically, modeOf } from "./state-file.ts";
import { holdNotes, onNotesTouched, onNotesWanted, saidOnce, touches, watchNotes } from "./notes-watch.ts";
import { isFlag, isNumber, isText, listOf, oneOf, optional, shaped } from "./state-shape.ts";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { MEMORY_IN_PROJECT_FILES, MEMORY_KINDS, MEMORY_ORIGINS, MEMORY_SCOPES, memoryDelta, memoryUndoneText, type MemoryPut, type EngineEvent, type MemoryNote, type MemoryOrigin, type MemoryLost, type MemoryRetired, type MemoryScope, type MemoryVersion } from "@navvied/protocol";
import { fuse } from "./embeddings.ts";
import { clean, scanText } from "./text-scan.ts";
import { WordIndex, alike, terms } from "./text-match.ts";
import { matchedBy, touchedFolders } from "./instructions.ts";
import { homeFrom } from "./where.ts";
import { checkCommand, squeezed } from "./declared-checks.ts";
import type { Comparison } from "./change-compare.ts";
import { HISTORY_MOST, historyFile, keepLost, lostTo, lostVersions, recordHash, type Lost } from "./memory-history.ts";
import { NOTES_LEDGER, addPrint, dropPrint, hasPrint, printsIn, recordPrint } from "./notes-written.ts";
import { STATE_WORDS } from "./state-words.ts";
import { correctedFact } from "./memory-correction.ts";
import { PROVING_LINES, digestOf, dropProvingLines, keepProvingLine, provingLineOf } from "./proving-lines.ts";
import { hideSecrets, secretsNow } from "./redact.ts";
import { untrusted } from "./tools/untrusted.ts";
import { EVIDENCE_JOIN, LIST_ITEM, authorOf, checkRecord, fromLines, mayBeUnsettled, mergeTwin, originOf, parseRecord, parseRecords, printRecords, recordBlocks, recordText, settled, twinOf, unsettled, type MemoryRecord, type RecordFile, type RecordKind, type RecordStatus } from "./memory-records.ts";

export const MEMORY_FILE = "memory.md";
export const PROJECT_MEMORY = join(".navvied", MEMORY_FILE);
export const LOCAL_MEMORY = join(".navvied", "local", MEMORY_FILE);
const HEADER = "# What navvied remembers\n\n";

export interface MemoryPaths {
  known?: () => readonly string[];
  conversation?: string;
  team?: string;
  teamName?: string;
  folders?: readonly string[];
  user?: string;
  computer?: string;
  project?: string;
  local?: string;
  trustedAt?: (dir: string) => boolean;
}

export type Scope = MemoryScope;
export type Origin = MemoryOrigin;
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

const TITLE_MOST = 80;

const dateOf = (r: MemoryRecord): string => /(\d{4}-\d{2}-\d{2})/.exec(r.author ?? "")?.[1] ?? "";
const titleOf = (text: string): string => { const first = /^(.+?[.!?])(\s|$)/.exec(text)?.[1] ?? text; return first.length <= TITLE_MOST ? first : `${first.slice(0, TITLE_MOST - 1)}…`; };
const textOf = (r: MemoryRecord): string => (r.title === r.body || r.body.startsWith(r.title.replace(/…$/, "")) ? r.body : `${r.title}: ${r.body}`);
const entryOf = (r: MemoryRecord): Entry => ({ id: r.id, date: dateOf(r), text: textOf(r), origin: originOf(r.author), line: "", marked: true });

const RECORDS_FORMAT = /^## /m;

function unfolded(r: MemoryRecord): MemoryRecord[] {
  const lines = r.body.split("\n"), old = parseEntries(r.body), notes = new Set(old.map((e) => e.line));
  if (!old.length) return [r];
  return [{ ...r, body: lines.filter((l) => !notes.has(l)).join("\n").trim() }, ...fromLines(old)];
}

function recordFile(raw: string): RecordFile {
  if (RECORDS_FORMAT.test(raw)) {
    const file = parseRecords(raw);
    return { ...file, records: file.records.flatMap(unfolded) };
  }
  const old = parseEntries(raw);
  const notes = new Set(old.map((e) => e.line));
  const kept = raw.split("\n").filter((l) => !notes.has(l)).join("\n").trimEnd();
  return { head: kept ? `${kept}\n\n` : HEADER, records: fromLines(old), read: [] };
}

interface Block { was: MemoryRecord; record: MemoryRecord; unfolded: readonly MemoryRecord[] }
interface ParsedFile { stamp: string; raw: string; file: RecordFile; blocks: ReadonlyMap<string, Block> }
const parsedFiles = new Map<string, ParsedFile>();
const NO_BLOCKS: ReadonlyMap<string, Block> = new Map();
const blockOf = (text: string): Block => { const was = parseRecord(text), record = settled(was); return { was, record, unfolded: unfolded(record) }; };

function parsedText(raw: string, known: ReadonlyMap<string, Block>, kept: Map<string, Block>): RecordFile {
  if (!RECORDS_FORMAT.test(raw)) return recordFile(raw);
  const { head, blocks } = recordBlocks(raw);
  const read = blocks.map((text) => { const block = kept.get(text) ?? known.get(text) ?? blockOf(text); kept.set(text, block); return { text, block }; });
  if (new Set(read.map((b) => b.block.record.id)).size !== read.length) return recordFile(raw);
  return { head, records: read.flatMap((b) => b.block.unfolded), read: read.map((b) => ({ text: b.text, was: b.block.was })) };
}

function freshParse(file: string, stamp: string, known: ParsedFile | undefined): ParsedFile {
  const raw = readNotes(file), blocks = new Map<string, Block>();
  return { stamp, raw, file: parsedText(raw, known?.blocks ?? NO_BLOCKS, blocks), blocks };
}

function parsedFile(file: string): ParsedFile {
  const stamp = stampOf(file) ?? "", known = parsedFiles.get(file);
  parsedFiles.delete(file);
  const now = known?.stamp === stamp ? known : freshParse(file, stamp, known);
  parsedFiles.set(file, now);
  if (parsedFiles.size > MOST_FILES_HELD) parsedFiles.delete(parsedFiles.keys().next().value!);
  return now;
}

function blockTextIn(text: string, id: string): string | undefined {
  const field = `\n- id: ${id}\n`, at = text.indexOf(field);
  if (!RECORDS_FORMAT.test(text) || at < 0 || at !== text.lastIndexOf(field)) return undefined;
  const before = text.lastIndexOf("\n## ", at), next = text.indexOf("\n## ", at), start = before < 0 ? text.indexOf("## ") : before + 1;
  return text.slice(start, next < 0 ? text.length : next + 1);
}

const recordOfBlock = (block: string, id: string, known: ReadonlyMap<string, Block>): MemoryRecord | undefined => { const record = (known.get(block) ?? blockOf(block)).record; return record.id === id ? record : undefined; };

function recordIn(text: string, id: string, known: ReadonlyMap<string, Block>): MemoryRecord | undefined {
  const block = blockTextIn(text, id);
  return (block === undefined ? undefined : recordOfBlock(block, id, known)) ?? recordFile(text).records.find((r) => r.id === id);
}

const isActive = (r: MemoryRecord): boolean => r.status === "active";
const liveRecords = (records: readonly MemoryRecord[]): LiveRecord[] => records.filter((r): r is LiveRecord => r.status !== "retired");

export function readNotes(file: string | undefined): string {
  if (!file) return "";
  try { return existsSync(file) ? readFileSync(file, "utf8") : ""; } catch { return ""; }
}

export interface Pending { id: string; scope: Scope; action: "add" | "replace" | "forget" | "retire"; text: string; target?: string; kind?: RecordKind; evidence?: string; paths?: string[]; origin: Origin; source: NoteSource; n?: number; at: number; unsupported?: string[]; proof?: string; reason?: string; was?: string; stale?: boolean; told?: boolean }
export interface RecordFields { title?: string; kind?: RecordKind; tags?: readonly string[]; evidence?: string; status?: RecordStatus; paths?: readonly string[] }
export type MemoryOp = ({ action: "add"; scope: Scope; text: string } & RecordFields) | ({ action: "replace"; scope: Scope; target: string; text: string; to?: Scope; was?: string } & RecordFields) | { action: "forget" | "retire"; scope: Scope; target: string; was?: string } | { action: "unretire"; scope: Scope; target: string; file: string };
export interface MemoryWho { today: string; origin: Origin; stage?: boolean; approved?: boolean; source?: NoteSource; n?: number; unsupported?: readonly string[]; why?: string; proof?: string; stale?: true }
export interface Saved { id: string; scope: Scope; title: string; at?: number }
export interface Undone { said: string; undone?: { id: string; at: number; title: string } }
export interface Kept { said: string; saved?: Saved; secret?: true }
export const SECRET_LEFT_OUT = "A secret was left out of memory.";

export const NOTES_PER_TURN = 5;
export const NOTES_BUDGET = 1_500;
export const SMALL_NOTES_PER_TURN = 3;
export const SMALL_NOTES_BUDGET = 600;
export const STANDING_BUDGET = 1_500;
export const SMALL_STANDING_BUDGET = 600;
const STANDING_KINDS: ReadonlySet<RecordKind> = new Set(["soul", "user", "instruction"]);

const filesOf = (paths: MemoryPaths, scope: Scope): string[] => {
  const one = scope === "folder" ? undefined : scope === "path" ? paths.project : paths[scope];
  return scope === "folder" ? [...(paths.folders ?? [])] : one ? [one] : [];
};
const files = (paths: MemoryPaths): string[] => [...new Set(MEMORY_SCOPES.flatMap((s) => filesOf(paths, s)))];
const belongs = (scope: Scope, r: MemoryRecord): boolean => (scope === "path" ? !!r.paths?.length : scope === "project" ? !r.paths?.length : true);
const recordsOf = (scope: Scope, records: readonly MemoryRecord[]): MemoryRecord[] => records.filter((r) => belongs(scope, r));
const pendingFile = (file: string): string => file.replace(/\.md$/, "") + ".pending.json";
const useFile = (file: string): string => file.replace(/\.md$/, "") + ".use.json";
const undoFile = (file: string): string => file.replace(/\.md$/, "") + ".undo.json";
const evalFile = (file: string): string => file.replace(/\.md$/, "") + ".eval.json";
const LINE_MOST = 400;
export const COMPARISONS_MOST = 50;
export const UNDO_MOST = 20;
const PLACES: Readonly<Record<Scope, string>> = { conversation: "this conversation", team: "the team", folder: "this folder", path: "matching files", user: "every project", computer: "every project on this computer", project: "this project", local: "this project, on this computer only" };
const ledgerOf = (paths: MemoryPaths): string | undefined => (paths.user ? join(dirname(paths.user), NOTES_LEDGER) : undefined);
const placeOf = (scope: Scope): Scope => (scope === "path" ? "project" : scope);
const whereOf = (paths: MemoryPaths, file: string): string => { const root = projectRoot(paths), at = resolve(file); return root && !relative(root, at).startsWith("..") ? relative(root, at).split("\\").join("/") : at; };
const prints = new WeakMap<MemoryRecord, Map<string, string>>();
function printAt(where: string, scope: Scope, record: MemoryRecord): string {
  const key = `${where}\0${placeOf(scope)}`, mine = prints.get(record) ?? new Map<string, string>();
  prints.set(record, mine);
  const print = mine.get(key) ?? recordPrint(where, placeOf(scope), record);
  mine.set(key, print);
  return print;
}
const printOf = (paths: MemoryPaths, file: string, scope: Scope, record: MemoryRecord): string => printAt(whereOf(paths, file), scope, record);
const isLink = (file: string): boolean => { try { return lstatSync(file).isSymbolicLink(); } catch { return false; } };
const NOT_PROJECT_CONTENT = (): boolean => false;
function projectContentIn(paths: MemoryPaths, file: string, scope: Scope): (record: MemoryRecord) => boolean {
  if (!PROJECT_SCOPES.has(scope)) return NOT_PROJECT_CONTENT;
  const ledger = ledgerOf(paths), written = ledger ? printsIn(ledger) : undefined, link = isLink(file), where = whereOf(paths, file);
  return (record) => link || !written?.has(printAt(where, scope, record));
}
const projectContent = (paths: MemoryPaths, file: string, scope: Scope, record: MemoryRecord): boolean => projectContentIn(paths, file, scope)(record);
function changeLedger(paths: MemoryPaths, change: (ledger: string) => void): void {
  const ledger = ledgerOf(paths);
  if (!ledger) return;
  try { change(ledger); } catch (error) { process.emitWarning(STATE_WORDS.ledgerNotKept(error instanceof Error ? error.message : String(error))); }
}
const recordWritten = (paths: MemoryPaths, file: string, scope: Scope, record: MemoryRecord): void => {
  changeLedger(paths, (ledger) => addPrint(ledger, printOf(paths, file, scope, record)));
  noteProvingLine(paths, scope, record);
};
const recordGone = (paths: MemoryPaths, file: string, scope: Scope, record: MemoryRecord): void => {
  changeLedger(paths, (ledger) => dropPrint(ledger, printOf(paths, file, scope, record)));
  changeLines(paths, (book) => dropProvingLines(book, projectKey(paths), liveProofs(paths)));
};
const HEADINGS: Readonly<Record<Scope, string>> = { conversation: "Notes you kept in this conversation", team: "Notes your team keeps", folder: "Notes you kept for this folder", path: "Notes you kept for the files you touched", user: "Notes you kept for every project", computer: "Notes you kept for this computer", project: "Notes you kept for this project", local: "Notes you kept for this project on this computer" };
const PROPOSED_BY_MEMBERS: ReadonlySet<Scope> = new Set(["team"]);
const IGNORE_ALL = "*\n";
const PROOF_REACH = 500;
const HOME_MARK = "~/";
const EVIDENCE_FILE = /^((?:[A-Za-z]:)?[^\s:]+?)(?::(\d+))?$/;
const PROJECT_SCOPES: ReadonlySet<Scope> = new Set(["folder", "path", "local", "project"]);
export const NO_PROJECT_HERE = "There is no project here: the conversation started in the home folder, so it is kept for every project.";
const NOT_READ_FOR_NOTES: ReadonlySet<string> = new Set(["node_modules", "vendor", "bower_components", ".venv", "venv", "site-packages"]);
export const readsNotesIn = (dir: string): boolean => !dir.split(/[\\/]/).some((part) => NOT_READ_FOR_NOTES.has(part));
export const placeIn = (paths: MemoryPaths, scope: Scope): Scope => (PROJECT_SCOPES.has(scope) && !paths.project ? "user" : scope);

export const projectRoot = (paths: MemoryPaths): string | undefined => (paths.project ? resolve(dirname(paths.project), "..") : undefined);

const proofOf = (paths: MemoryPaths, scope: Scope, evidence: string | undefined): string | undefined => evidence?.split(EVIDENCE_JOIN).map((one) => proofOfOne(paths, scope, one.trim())).find((proof) => proof !== undefined);

function evidenceFile(paths: MemoryPaths, scope: Scope, named: string): string | undefined {
  if (named.startsWith(HOME_MARK)) return join(homeFrom(), named.slice(HOME_MARK.length));
  if (isAbsolute(named)) return named;
  const root = projectRoot(paths);
  if (!PROJECT_SCOPES.has(scope) || !root) return undefined;
  const file = resolve(root, named), inside = relative(root, file);
  return !inside || inside.startsWith("..") || isAbsolute(inside) ? undefined : file;
}

interface EvidenceText { file: string; content: string; line?: number }
type LineText = EvidenceText & { line: number };

function evidenceText(paths: MemoryPaths, scope: Scope, evidence: string): EvidenceText | undefined {
  const m = EVIDENCE_FILE.exec(evidence);
  const file = m ? evidenceFile(paths, scope, m[1]!) : undefined;
  if (!file) return undefined;
  try {
    if (!statSync(file).isFile()) return undefined;
    return { file, content: readFileSync(file, "utf8"), ...(m![2] ? { line: Number(m![2]) } : {}) };
  } catch { return undefined; }
}


function proofOfOne(paths: MemoryPaths, scope: Scope, evidence: string): string | undefined {
  const found = evidenceText(paths, scope, evidence);
  if (!found) return undefined;
  const line = found.line === undefined ? found.content : found.content.split("\n")[found.line - 1];
  return line === undefined ? undefined : digestOf(line);
}

function lineProving(found: LineText, proof: string): string | undefined {
  const lines = found.content.split("\n"), at = found.line - 1;
  for (let step = 0; step <= PROOF_REACH; step++) {
    const line = [lines[at - step], lines[at + step]].find((l) => l !== undefined && digestOf(l) === proof);
    if (line !== undefined) return line;
  }
  return undefined;
}

const provesAgain = (found: EvidenceText, proof: string): boolean => (found.line === undefined ? digestOf(found.content) === proof : lineProving({ ...found, line: found.line }, proof) !== undefined);

const lineEvidence = (paths: MemoryPaths, scope: Scope, record: MemoryRecord): LineText | undefined =>
  record.evidence?.split(EVIDENCE_JOIN).map((one) => evidenceText(paths, scope, one.trim())).find((text): text is LineText => text?.line !== undefined);

const projectKey = (paths: MemoryPaths): string => { const root = projectRoot(paths); return root ? digestOf(root) : ""; };
const linesBook = (paths: MemoryPaths): string | undefined => (paths.user ? join(dirname(paths.user), PROVING_LINES) : undefined);
const liveProofs = (paths: MemoryPaths): ReadonlySet<string> => new Set(files(paths).flatMap((f) => readRecords(f).records.flatMap((r) => (r.proof ? [r.proof] : []))));
const keepable = (line: string): boolean => line.length <= LINE_MOST && hideSecrets(line) === line && !line.includes(homeFrom());

function changeLines(paths: MemoryPaths, change: (book: string) => void): void {
  const book = linesBook(paths);
  if (!book) return;
  try { change(book); } catch (error) { process.emitWarning(STATE_WORDS.lineNotKept(error instanceof Error ? error.message : String(error))); }
}

function noteProvingLine(paths: MemoryPaths, scope: Scope, record: MemoryRecord): void {
  const found = lineEvidence(paths, scope, record), line = found && record.proof ? lineProving(found, record.proof) : undefined;
  if (line !== undefined && keepable(line)) changeLines(paths, (book) => keepProvingLine(book, projectKey(paths), line, liveProofs(paths)));
}

function correctionOf(paths: MemoryPaths, scope: Scope, record: MemoryRecord): string | undefined {
  const book = linesBook(paths), found = lineEvidence(paths, scope, record), was = book && record.proof ? provingLineOf(book, record.proof) : undefined;
  return was !== undefined && found ? correctedFact(record.body, was, found.content.split("\n")) : undefined;
}

const stillProven = (paths: MemoryPaths, scope: Scope, record: MemoryRecord): boolean => {
  if (!record.proof) return true;
  const found = record.evidence?.split(EVIDENCE_JOIN).map((one) => evidenceText(paths, scope, one.trim())).find((text) => text !== undefined);
  return found !== undefined && provesAgain(found, record.proof);
};

const evidenceStamp = (paths: MemoryPaths, scope: Scope, evidence: string | undefined): string =>
  (evidence ?? "").split(EVIDENCE_JOIN).map((one) => { const m = EVIDENCE_FILE.exec(one.trim()), file = m ? evidenceFile(paths, scope, m[1]!) : undefined; return file ? stampOf(file) ?? "gone" : ""; }).join("|");
const placeName = (scope: Scope): string => PLACES[scope];
export const namesFile = (paths: MemoryPaths, scope: Scope, evidence: string | undefined): boolean => proofOf(paths, scope, evidence) !== undefined;

function keptOutOfGit(file: string): void {
  const ignore = join(dirname(file), ".gitignore");
  if (!existsSync(ignore)) writeAtomically(ignore, IGNORE_ALL, { mode: "kept" });
}
const oneLine = (t: string): string => t.replace(/\s+/g, " ").trim();
const linesOfParagraph = (paragraph: string): string => paragraph.split("\n").reduce<string[]>((lines, line) => (LIST_ITEM.test(line) || !lines.length ? [...lines, oneLine(line)] : [...lines.slice(0, -1), oneLine(`${lines.at(-1)} ${line}`)]), []).filter(Boolean).join("\n");
const paragraphs = (t: string): string => t.split(/\n\s*\n/).map(linesOfParagraph).filter(Boolean).join("\n\n");
const isUses = (v: unknown): v is Record<string, number> => typeof v === "object" && v !== null && !Array.isArray(v) && Object.values(v).every((n) => typeof n === "number");
const usesOf = (file: string | undefined): Record<string, number> => (file ? readState<Record<string, number>>(useFile(file), isUses) ?? {} : {});

function countUse(file: string, ids: readonly string[]): void {
  if (!ids.length) return;
  try {
    lockedChange(useFile(file), () => {
      const uses = usesOf(file);
      for (const id of ids) uses[id] = (uses[id] ?? 0) + 1;
      writeAtomically(useFile(file), JSON.stringify(uses), { durable: false });
    });
  } catch (error) { process.emitWarning(STATE_WORDS.useNotCounted(error instanceof Error ? error.message : String(error))); }
}

interface UndoStep { at: number; id: string; title: string; was: string; head?: number; tail?: number; put?: string; record?: string; after?: string; now: string; scope?: Scope; printed?: string }
const isAnyText = (v: unknown): v is string => typeof v === "string";
const isUndoList = listOf(shaped({ at: isNumber, id: isText, title: isText, was: isAnyText, head: optional(isNumber), tail: optional(isNumber), put: optional(isAnyText), record: optional(isAnyText), after: optional(isAnyText), now: isText, scope: optional(oneOf(...MEMORY_SCOPES)), printed: optional(isText) }));
const isWhole = (step: UndoStep): boolean => !step.head && !step.tail;
function stepOf(was: string, next: string, id: string): Pick<UndoStep, "was" | "head" | "tail" | "put" | "record" | "after"> {
  const block = blockTextIn(was, id), after = blockTextIn(next, id);
  if ((block === undefined && was.includes(`- id: ${id}`)) || (after === undefined && next.includes(`- id: ${id}`))) return { was, head: 0, tail: 0 };
  const patch = patchOf(was, next);
  return { ...patch, put: next.slice(patch.head, next.length - patch.tail), record: block ?? "", after: after ?? "" };
}
const withoutStepShape = ({ head: _head, tail: _tail, put: _put, record: _record, after: _after, ...rest }: UndoStep): Omit<UndoStep, "head" | "tail" | "put" | "record" | "after"> => rest;
const wasOf = (step: UndoStep, now: string): string => `${now.slice(0, step.head ?? 0)}${step.was}${now.slice(now.length - (step.tail ?? 0))}`;
function patchOf(was: string, now: string): { was: string; head: number; tail: number } {
  const most = Math.min(was.length, now.length);
  let head = 0, tail = 0;
  while (head < most && was.charCodeAt(head) === now.charCodeAt(head)) head++;
  while (tail < most - head && was.charCodeAt(was.length - 1 - tail) === now.charCodeAt(now.length - 1 - tail)) tail++;
  return { was: was.slice(head, was.length - tail), head, tail };
}
const undoSteps = (file: string): UndoStep[] => readState<UndoStep[]>(undoFile(file), isUndoList) ?? [];
const digest = (text: string): string => createHash("sha1").update(text).digest("hex");

const CHANGED_MEANWHILE = "Error: the memory file changed while you were editing it. Try again.";

type Replaced = { failed: string } | { at?: number };

function stepTime(steps: readonly UndoStep[]): number {
  const now = Date.now(), last = steps.at(-1)?.at ?? 0;
  return now > last ? now : last + 1;
}

const AS_ASKED = "as asked";
type Merge = (current: RecordFile) => RecordFile | typeof AS_ASKED | undefined;
const sameRecordAs = (a: MemoryRecord | undefined, b: MemoryRecord | undefined): boolean => a === b || (a !== undefined && b !== undefined && recordText(a) === recordText(b));
const onRecord = (id: string, base: MemoryRecord | undefined, after: MemoryRecord | undefined): Merge => (current) => {
  const at = current.records.findIndex((r) => r.id === id), now = at < 0 ? undefined : current.records[at];
  if (!sameRecordAs(now, base)) return sameRecordAs(now, after) ? AS_ASKED : undefined;
  const records = after === undefined ? current.records.filter((_, i) => i !== at) : at < 0 ? [...current.records, after] : current.records.map((r, i) => (i === at ? after : r));
  return { ...current, records };
};

function replaceFile(file: string, before: string, after: string, backup: boolean, change?: { id: string; title: string; scope?: Scope; printed?: string }, merge?: Merge): Replaced {
  return lockedChange(file, (): Replaced => {
    const current = existsSync(file) ? readFileSync(file, "utf8") : "", merged = current === before ? undefined : merge?.(parsedFile(file).file);
    if (merged === AS_ASKED) return {};
    if (current !== before && !merged) return { failed: CHANGED_MEANWHILE };
    const was = merged ? current : before, next = merged ? printRecords(merged) : after;
    const steps = undoSteps(file), last = steps.at(-1), at = stepTime(steps);
    const undo = change ? [...steps, { at, ...change, ...stepOf(was, next, change.id), now: digest(next) }].slice(-UNDO_MOST) : last?.now === digest(was) ? [...steps.slice(0, -1), { ...withoutStepShape(last), ...stepOf(wasOf(last, was), next, last.id), now: digest(next) }] : undefined;
    writeAllAtomically([
      ...(backup && was ? [{ path: `${file}.bak`, data: was, mode: modeOf(file) ?? ("kept" as const) }] : []),
      { path: file, data: next, mode: "kept" as const },
      ...(undo ? [{ path: undoFile(file), data: JSON.stringify(undo), mode: "kept" as const }] : []),
    ]);
    return { at };
  }, { mode: "kept" });
}

function readRecords(file: string): RecordFile {
  const { raw: was, file: records } = parsedFile(file), old = unsettled(records);
  if (old) { try { replaceFile(file, was, printRecords(records), true, { id: old.id, title: old.title }); } catch { return records; } }
  return records;
}

export const lastChange = (paths: MemoryPaths): LastChange | undefined => { const secrets = secretsOnce(); return placesIn(paths).flatMap((p) => listedPlace(paths, p, secrets).last ?? []).sort((a, b) => b.at - a.at)[0]; };

const NOTHING_TO_UNDO = "Error: there is nothing to undo.";
const CHANGED_AGAIN = "Error: Changed again since. Edit it in Memory.";
const matches = (id: string | undefined, at: number | undefined) => (step: UndoStep): boolean => (id === undefined || step.id === id) && (at === undefined || step.at === at);

const foundOnce = (text: string, part: string): boolean => part !== "" && text.indexOf(part) >= 0 && text.indexOf(part) === text.lastIndexOf(part);

function recordUndone(text: string, step: UndoStep, known: ReadonlyMap<string, Block>): string | undefined {
  if (step.record === undefined || step.after === undefined) return undefined;
  const now = parsedText(text, known, new Map()), at = now.records.findIndex((r) => r.id === step.id), block = blockTextIn(text, step.id);
  const back = step.record ? recordOfBlock(step.record, step.id, known) : undefined, wrote = step.after ? recordOfBlock(step.after, step.id, known) : undefined;
  if ((step.record && !back) || (step.after && !wrote) || !sameRecordAs(at < 0 ? undefined : now.records[at], wrote)) return undefined;
  if (step.put !== undefined && foundOnce(text, step.put)) return text.replace(step.put, () => step.was);
  if (at >= 0 && block === undefined) return undefined;
  if (block === undefined) return `${text}${text.endsWith("\n\n") || !text ? "" : text.endsWith("\n") ? "\n" : "\n\n"}${step.record}`;
  return text.replace(block, () => step.record!);
}

function undoneText(file: string, step: UndoStep): string | undefined {
  const parsed = parsedFile(file);
  return digest(parsed.raw) === step.now ? wasOf(step, parsed.raw) : recordUndone(parsed.raw, step, parsed.blocks);
}

export function undoChange(paths: MemoryPaths, id?: string, at?: number): Undone {
  const wanted = matches(id, at), file = files(paths).map((f) => ({ f, step: undoSteps(f).findLast(wanted) })).filter((x) => x.step).sort((a, b) => b.step!.at - a.step!.at)[0]?.f;
  if (!file) return { said: id === undefined ? NOTHING_TO_UNDO : CHANGED_AGAIN };
  try {
    return lockedChange(file, (): Undone => {
      const steps = undoSteps(file), step = steps.findLast(wanted);
      if (!step) return { said: id === undefined ? NOTHING_TO_UNDO : CHANGED_AGAIN };
      const back = undoneText(file, step);
      if (back === undefined) return { said: CHANGED_AGAIN };
      const undone = step.scope ? parsedFile(file).file.records.find((r) => r.id === step.id) : undefined;
      writeAtomically(file, back, { mode: "kept" });
      writeAtomically(undoFile(file), JSON.stringify(steps.filter((s) => s !== step)), { mode: "kept" });
      if (undone && step.scope) recordGone(paths, file, step.scope, undone);
      if (step.printed) changeLedger(paths, (ledger) => addPrint(ledger, step.printed!));
      return { said: memoryUndoneText(step.title), undone: { id: step.id, at: step.at, title: step.title } };
    }, { mode: "kept" });
  } catch (e) { return { said: `Error: could not undo: ${e instanceof Error ? e.message : String(e)}` }; }
}

type Scrub = (text: string) => string;
const versionOf = (r: MemoryRecord, at: number, scrub: Scrub = clean): MemoryVersion => ({ at, title: scrub(r.title), body: scrub(r.body), tags: r.tags });
const sameVersion = (a: MemoryVersion, b: MemoryVersion): boolean => a.title === b.title && a.body === b.body && a.tags.join("\n") === b.tags.join("\n");

type StepVersions = Map<string, MemoryVersion | null>;
type LastChange = { id: string; title: string; at: number };
interface FileHistory { versions: Map<string, MemoryVersion[]>; lost: Map<string, MemoryVersion[]>; steps: StepVersions; last?: LastChange; undoable?: string }

const lostVersionOf = (l: Lost, scrub: Scrub = clean): MemoryLost => ({ ...versionOf(l.record, l.at, scrub), id: l.id, lost: l.how });
const newestFirst = <T extends MemoryVersion>(list: readonly T[]): T[] => [...list].sort((a, b) => b.at - a.at);

function lostById(file: string, scrub: Scrub): Map<string, MemoryVersion[]> {
  const byId = new Map<string, MemoryVersion[]>();
  for (const l of lostVersions(file)) { const { id: _id, ...version } = lostVersionOf(l, scrub); byId.set(l.id, [...(byId.get(l.id) ?? []), version]); }
  return byId;
}

const stepKey = (step: UndoStep): string => `${step.at}:${step.id}`;
const recordBefore = (step: UndoStep, known: ReadonlyMap<string, Block>): MemoryRecord | undefined =>
  step.record !== undefined ? (step.record ? recordOfBlock(step.record, step.id, known) : undefined) : isWhole(step) ? recordIn(step.was, step.id, known) : undefined;
const stepVersion = (step: UndoStep, scrub: Scrub, known: ReadonlyMap<string, Block>): MemoryVersion | null => { const record = recordBefore(step, known); return record ? versionOf(record, step.at, scrub) : null; };

function fileHistory(file: string, raw: string, scrub: Scrub, seen: StepVersions, known: ReadonlyMap<string, Block>): FileHistory {
  const steps = [...undoSteps(file)].reverse(), versions = new Map<string, MemoryVersion[]>(), kept: StepVersions = new Map();
  for (const step of steps) {
    const key = stepKey(step), version = seen.has(key) ? seen.get(key)! : stepVersion(step, scrub, known);
    kept.set(key, version);
    if (!version) continue;
    const list = versions.get(step.id) ?? [];
    if (!list.some((v) => sameVersion(v, version))) versions.set(step.id, [...list, version]);
  }
  const last = steps[0];
  return { versions, lost: lostById(file, scrub), steps: kept, ...(last ? { last: { id: last.id, title: last.title, at: last.at } } : {}), ...(last && digest(raw) === last.now ? { undoable: last.id } : {}) };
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

export const keep = (paths: MemoryPaths, op: MemoryOp, who: MemoryWho): string => keepRecord(paths, op, who).said;

export function noteNamed(paths: MemoryPaths, scope: Scope, target: string): { id: string } | undefined {
  const file = targetFile(paths, { action: "forget", scope, target });
  const found = file ? find(liveRecords(recordsOf(scope, readRecords(file).records)).map(entryOf), target) : undefined;
  return found && typeof found !== "string" ? { id: found.id } : undefined;
}

const changes = (op: MemoryOp): op is Extract<MemoryOp, { action: "add" | "replace" }> => op.action === "add" || op.action === "replace";

function targetFile(paths: MemoryPaths, op: MemoryOp): string | undefined {
  const all = filesOf(paths, op.scope);
  if (op.action === "add") return all[0];
  if (op.action === "unretire") return all.find((f) => f === op.file);
  return all.find((f) => readRecords(f).records.some((r) => r.id === op.target.trim())) ?? all[0];
}

function noteBody(op: Extract<MemoryOp, { action: "add" | "replace" }>): { text: string } | { error: string } {
  const found = scanText([op.text, op.title ?? "", ...(op.tags ?? []), ...(op.paths ?? [])].join("\n"));
  if (found.length) return { error: `Error: not kept, the note has ${found.join(", ")}. A note is a plain fact about the person or the project.` };
  const text = clean(paragraphs(op.text)).replace(/^\d{4}-\d{2}-\d{2}: +/, "");
  return text ? { text } : { error: "Error: the note is empty." };
}

export type NewNote = Extract<MemoryOp, { action: "add" }>;

export function sortNotes(paths: MemoryPaths, notes: readonly NewNote[]): { fresh: NewNote[]; already: number; refused: number } {
  const have = files(paths).flatMap((f) => liveRecords(readRecords(f).records) as MemoryRecord[]);
  const taken = new Set(have.map((r) => r.id));
  const sorted = { fresh: [] as NewNote[], already: 0, refused: 0 };
  for (const note of notes) {
    const body = noteBody(note);
    const record = "error" in body || !filesOf(paths, note.scope).length ? undefined : recordOf(note, body.text, newId(taken), undefined, "");
    if (!record || checkRecord(record) || hideSecrets(note.text) !== note.text) sorted.refused++;
    else if (twinOf(record, have)) sorted.already++;
    else { sorted.fresh.push(note); have.push(record); taken.add(record.id); }
  }
  return sorted;
}

interface Twin { file: string; scope: Scope; record: MemoryRecord }

const mayWrite = (scope: Scope, who: MemoryWho): boolean => !PROPOSED_BY_MEMBERS.has(scope) || who.origin === "user" || who.approved === true;

function twinAcross(paths: MemoryPaths, file: string, record: MemoryRecord, who: MemoryWho, without?: string): Twin | undefined {
  const places = placesOf(paths).filter((p) => hasOwnFile(p.scope) && mayWrite(p.scope, who)).sort((a, b) => Number(b.file === file) - Number(a.file === file));
  for (const p of places) {
    const theirs = projectContentIn(paths, p.file, p.scope), found = twinOf(record, readRecords(p.file).records.filter((r) => r.id !== without && !theirs(r)));
    if (found) return { file: p.file, scope: found.paths?.length ? "path" : p.scope, record: found };
  }
  return undefined;
}

function provedAgain(paths: MemoryPaths, scope: Scope, record: MemoryRecord): MemoryRecord {
  const { proof: _was, ...unproved } = record;
  const proof = proofOf(paths, scope, record.evidence);
  return proof ? { ...unproved, proof } : unproved;
}

function mergeInto(paths: MemoryPaths, twin: Twin, repeat: MemoryRecord): Kept {
  const { raw: was, file: records } = parsedFile(twin.file), kept = records.records.find((r) => r.id === twin.record.id);
  if (!kept) return { said: CHANGED_MEANWHILE };
  const record = provedAgain(paths, twin.scope, mergeTwin(kept, repeat));
  const replaced = recordText(record) !== recordText(kept) ? replaceFile(twin.file, was, printRecords({ ...records, records: records.records.map((r) => (r.id === record.id ? record : r)) }), true, { id: record.id, title: record.title }, onRecord(record.id, kept, record)) : undefined;
  if (replaced && "failed" in replaced) return { said: replaced.failed };
  if (replaced) recordWritten(paths, twin.file, twin.scope, record);
  countUse(twin.file, [record.id]);
  return { said: `Merged with ${record.id} for ${placeName(twin.scope)}: ${record.body}`, saved: { id: record.id, scope: twin.scope, title: record.title, ...(replaced?.at !== undefined ? { at: replaced.at } : {}) } };
}

const holdsSecret = (paths: MemoryPaths, op: Extract<MemoryOp, { action: "add" | "replace" }>): boolean => {
  const known = paths.known?.() ?? [];
  return [op.text, op.title ?? "", op.evidence ?? ""].some((t) => hideSecrets(t, known) !== t);
};

export function keepRecord(paths: MemoryPaths, op: MemoryOp, who: MemoryWho, without?: string): Kept {
  if (op.action === "replace" && op.to && op.to !== op.scope) return move(paths, op, op.to, who);
  const file = targetFile(paths, op);
  if (!file) return { said: op.action === "unretire" ? NOT_RETIRED : `Error: there is no place for notes for ${placeName(op.scope)} here.` };
  if (op.action === "add" && op.scope === "path" && !op.paths?.length) return { said: "Error: a note for matching files needs paths, such as src/**/*.ts." };
  if (changes(op) && holdsSecret(paths, op)) return { said: SECRET_LEFT_OUT, secret: true };
  const drafting = changes(op) ? noteBody(op) : { text: "" };
  if ("error" in drafting) return { said: drafting.error };
  const { text } = drafting;
  const shape = changes(op) && who.stage && who.origin !== "user" ? checkRecord({ id: "draft0", title: text, body: text, kind: op.kind ?? "note", tags: [], status: "active", author: authorOf(who.origin, who.today) }) : undefined;
  if (shape) return { said: `Error: not kept. ${shape}` };
  if (op.action !== "unretire" && (who.stage || (PROPOSED_BY_MEMBERS.has(op.scope) && who.origin !== "user" && !who.approved))) return { said: stage(file, op, text || forgottenTitle(file, op), who) };
  try {
    const { raw: was, file: records } = parsedFile(file);
    const mine = op.action === "add" ? undefined : op.action === "unretire" ? retiredEntry(op.scope, records.records, op.target) : find(liveRecords(recordsOf(op.scope, records.records)).map(entryOf), op.target);
    if (typeof mine === "string") return { said: mine };
    const at = mine ? records.records.findIndex((r) => r.id === mine.id) : -1;
    const id = at >= 0 ? records.records[at]!.id : newId(new Set(records.records.map((r) => r.id)));
    const old = at >= 0 ? records.records[at] : undefined;
    if (who.approved && "was" in op && op.was && (!old || recordHash(old) !== op.was)) return { said: CHANGED_SINCE_PROPOSED };
    const wasTheirs = old !== undefined && !projectContent(paths, file, op.scope, old);
    const correction = who.approved === true && op.action === "replace" && who.origin !== "user" && old !== undefined;
    const drafted = changes(op) ? recordOf(op, text, id, who.approved && op.action === "replace" ? placeAndKindOf(old) : old, authorOf(correction ? originOf(old.author) : who.origin, who.today)) : op.action === "retire" ? retired(old as LiveRecord, who.today) : op.action === "unretire" ? broughtBack(old!) : old!;
    const record: MemoryRecord = changes(op) ? provedAgain(paths, op.scope, drafted) : drafted;
    if (changes(op) || op.action === "unretire") {
      const refused = changes(op) && record.body !== old?.body ? checkRecord(record) : undefined;
      if (refused) return { said: `Error: not kept. ${refused}` };
      const across = op.action === "add" ? twinAcross(paths, file, record, who, without) : op.action === "unretire" ? twinAcross(paths, file, record, who, record.id) : undefined;
      if (across) return op.action === "add" ? mergeInto(paths, across, record) : { said: alreadyKept(across.record) };
      const theirs = projectContentIn(paths, file, op.scope), twin = twinOf(record, records.records.filter((r) => op.action !== "add" || !theirs(r)));
      if (twin) return { said: `${alreadyKept(twin)} To change it, use replace with target ${twin.id}.` };
    }
    const next = { ...records, records: op.action === "forget" ? records.records.filter((_, i) => i !== at) : at >= 0 ? records.records.map((r, i) => (i === at ? record : r)) : [...records.records, record] };
    const replaced = replaceFile(file, was, printRecords(next), op.action !== "add", { id, title: record.title, scope: op.scope, ...(wasTheirs ? { printed: printOf(paths, file, op.scope, old!) } : {}) }, onRecord(id, old, op.action === "forget" ? undefined : record));
    if ("failed" in replaced) return { said: replaced.failed };
    if (old) recordGone(paths, file, op.scope, old);
    if (changes(op) || (wasTheirs && op.action !== "forget")) recordWritten(paths, file, op.scope, record);
    if (op.scope === "local") keptOutOfGit(file);
    if (op.action !== "add") dropProposals(file, id);
    if (op.action === "forget") return { said: `Forgot for ${placeName(op.scope)}: ${mine!.text}` };
    if (op.action === "retire") return { said: `Retired for ${placeName(op.scope)}: ${mine!.text}` };
    if (op.action === "unretire") return { said: `Brought back for ${placeName(op.scope)}: ${mine!.text}` };
    const scope: Scope = record.paths?.length ? "path" : op.scope;
    return { said: `${op.action === "add" ? "Remembered" : "Replaced"} for ${placeName(scope)} (id ${id}): ${text}`, saved: { id, scope, title: record.title, ...(replaced.at !== undefined ? { at: replaced.at } : {}) } };
  } catch (e) { return { said: `Error: could not write the note: ${e instanceof Error ? e.message : String(e)}` }; }
}

export function draftLesson(paths: MemoryPaths, op: MemoryOp, who: MemoryWho): { name: string; before?: string; after: string } | undefined {
  const file = targetFile(paths, op);
  if (!file || !changes(op)) return undefined;
  const body = noteBody(op);
  if ("error" in body) return undefined;
  const records = readRecords(file).records;
  const mine = op.action === "replace" ? find(liveRecords(recordsOf(op.scope, records)).map(entryOf), op.target) : undefined;
  if (typeof mine === "string") return undefined;
  const old = records.find((r) => r.id === mine?.id);
  const record = recordOf(op, body.text, old?.id ?? "draft0", old, "");
  if (checkRecord(record)) return undefined;
  const across = op.action === "add" ? twinAcross(paths, file, record, who) : undefined;
  if (across) return { name: across.record.title, before: recordText(across.record), after: recordText(mergeTwin(across.record, { ...record, author: authorOf(who.origin, who.today) })) };
  if (twinOf(record, records)) return undefined;
  return { name: record.title, ...(old ? { before: recordText(old) } : {}), after: recordText(record) };
}

export function keepComparison(paths: MemoryPaths, scope: Scope, name: string, comparison: Comparison, today: string): void {
  const file = filesOf(paths, scope)[0];
  if (!file) return;
  lockedChange(evalFile(file), () => {
    const list = readState<unknown[]>(evalFile(file), Array.isArray) ?? [];
    writeAtomically(evalFile(file), JSON.stringify([...list, { date: today, name, comparison }].slice(-COMPARISONS_MOST)), { mode: "kept" });
  }, { mode: "kept" });
}

function move(paths: MemoryPaths, op: Extract<MemoryOp, { action: "replace" }>, to: Scope, who: MemoryWho): Kept {
  const was = filesOf(paths, op.scope).flatMap((f) => liveRecords(recordsOf(op.scope, readRecords(f).records))).find((r) => r.id === op.target);
  if (!was) return { said: `Error: no note with id ${op.target} for ${placeName(op.scope)}.` };
  const globs = op.paths ?? was.paths;
  const added = keepRecord(paths, { action: "add", scope: to, text: op.text, title: op.title ?? was.title, kind: op.kind ?? was.kind, tags: op.tags ?? was.tags, ...(op.evidence ?? was.evidence ? { evidence: op.evidence ?? was.evidence } : {}), ...(to === "path" && globs ? { paths: globs } : {}), ...(op.status ? { status: op.status } : {}) }, who, was.id);
  if (!added.saved) return added;
  const left = keep(paths, { action: "forget", scope: op.scope, target: was.id }, who);
  return left.startsWith("Forgot") ? { said: `Moved to ${placeName(to)}: ${op.text}`, saved: added.saved } : { said: `${added.said}. ${left}` };
}

const CHANGED_SINCE_PROPOSED = "Error: that note changed since this was proposed, so nothing was done. Look at it again.";
const placeAndKindOf = (old: MemoryRecord | undefined): MemoryRecord | undefined => (old ? { id: old.id, title: "", body: "", tags: [], status: "active", kind: old.kind, ...(old.paths?.length ? { paths: old.paths } : {}) } : undefined);

function recordOf(op: Extract<MemoryOp, { action: "add" | "replace" }>, text: string, id: string, was: MemoryRecord | undefined, author: string): MemoryRecord {
  const title = op.title && oneLine(op.title) ? clean(oneLine(op.title)) : titleOf(text);
  const tags = op.tags ? [...new Set(op.tags.map((t) => clean(oneLine(t))).filter(Boolean))] : was?.tags ?? [];
  const evidence = op.evidence && oneLine(op.evidence) ? clean(oneLine(op.evidence)) : was?.evidence;
  const paths = op.paths ? [...new Set(op.paths.map((p) => oneLine(p)).filter(Boolean))] : was?.paths;
  return { id, title, body: text, kind: op.kind ?? was?.kind ?? "note", tags, status: op.status ?? "active", author, ...(evidence ? { evidence } : {}), ...(paths?.length ? { paths } : {}) };
}

const forgottenTitle = (file: string, op: MemoryOp): string => (op.action === "forget" ? clean(readRecords(file).records.find((r) => r.id === op.target.trim())?.title ?? "") : "");

function stage(file: string, op: Exclude<MemoryOp, { action: "unretire" }>, text: string, who: MemoryWho): string {
  try {
    lockedChange(pendingFile(file), () => {
      const list = pendingOf(file);
      const target = "target" in op ? readRecords(file).records.find((r) => r.id === op.target.trim()) : undefined;
      list.push({ id: `p${Math.random().toString(36).slice(2, 7)}`, scope: op.scope, action: op.action, text: clean(text), ...("target" in op ? { target: op.target } : {}), ...(target ? { was: recordHash(target) } : {}), ...(changes(op) && op.kind ? { kind: op.kind } : {}), ...(changes(op) && op.evidence ? { evidence: op.evidence } : {}), ...(changes(op) && op.paths?.length ? { paths: [...op.paths] } : {}), origin: who.origin, source: who.source ?? (who.origin === "web" ? "web" : "tool"), ...(who.n ? { n: who.n } : {}), at: Date.now(), ...(who.unsupported?.length ? { unsupported: [...who.unsupported] } : {}), ...(who.proof ? { proof: who.proof } : {}), ...(who.why ? { reason: who.why } : {}), ...(who.stale ? { stale: true } : {}) });
      writeAtomically(pendingFile(file), JSON.stringify(list.slice(-50)));
    });
    const why = `${who.unsupported?.length ? ` These words are not in the person's messages: ${who.unsupported.join(", ")}.` : ""}${who.why ? ` ${who.why}` : ""}`;
    return `Not kept yet: the person is asked first (${op.action}: ${text || ("target" in op ? op.target : "")}).${why}`;
  } catch (e) { return `Error: could not stage the note: ${e instanceof Error ? e.message : String(e)}`; }
}

function dropProposals(file: string, target: string): void {
  lockedChange(pendingFile(file), () => {
    const list = pendingOf(file), left = list.filter((p) => p.target !== target);
    if (left.length < list.length) writeAtomically(pendingFile(file), JSON.stringify(left));
  });
}

const takeOne = (file: string, id: string, only?: Scope): Pending | undefined =>
  lockedChange(pendingFile(file), () => {
    const list = pendingOf(file), found = list.find((x) => x.id === id && (!only || x.scope === only));
    if (found) writeAtomically(pendingFile(file), JSON.stringify(list.filter((x) => x !== found)));
    return found;
  });

function pendingOf(file: string): Pending[] {
  return readState<Pending[]>(pendingFile(file), isPendingList) ?? [];
}

const isPendingList = listOf(shaped({ id: isText, scope: oneOf(...MEMORY_SCOPES), action: oneOf("add", "replace", "forget", "retire"), text: isText, target: optional(isText), kind: optional(oneOf(...MEMORY_KINDS)), evidence: optional(isText), paths: optional(listOf(isText)), origin: oneOf(...MEMORY_ORIGINS), source: optional(oneOf("message", "file", "web", "tool")), n: optional(isNumber), at: isNumber, unsupported: optional(listOf(isText)), proof: optional(isText), reason: optional(isText), was: optional(isText), stale: optional(isFlag), told: optional(isFlag) }));

export const pendingNotes = (paths: MemoryPaths): Pending[] => files(paths).flatMap(pendingOf);

export const pendingEvent = (paths: MemoryPaths): Extract<EngineEvent, { ev: "memory.pending" }> => {
  const items = pendingNotes(paths).map(({ id, scope, action, text, target, origin, source, n, at, unsupported, proof, reason, kind, evidence }) => ({ id, scope, action, text, ...(target ? { target } : {}), ...(kind ? { kind } : {}), ...(evidence ? { evidence } : {}), origin, source: source ?? (origin === "web" ? "web" as const : "tool" as const), ...(n ? { n } : {}), at, ...(unsupported?.length ? { unsupported } : {}), ...(proof ? { proof } : {}), ...(reason ? { reason } : {}), ...(scope === "team" && paths.teamName ? { team: paths.teamName } : {}) }));
  return { ev: "memory.pending", count: items.length, items };
};

export interface TakenPending { paths: MemoryPaths; op: MemoryOp; origin: Origin }

export function takePending(paths: MemoryPaths, id: string, only?: Scope): TakenPending | string {
  for (const file of only ? filesOf(paths, only) : files(paths)) {
    let p: Pending | undefined;
    try { p = takeOne(file, id, only); } catch (e) { return `Error: could not change what is waiting: ${e instanceof Error ? e.message : String(e)}`; }
    if (!p) continue;
    const there: MemoryPaths = p.scope === "folder" ? { ...paths, folders: [file] } : paths;
    const fields = { ...(p.kind ? { kind: p.kind } : {}), ...(p.evidence ? { evidence: p.evidence } : {}) };
    const was = p.was ? { was: p.was } : {};
    const op: MemoryOp = p.action === "add" ? { action: "add", scope: p.scope, text: p.text, ...fields, ...(p.paths ? { paths: p.paths } : {}) } : p.action === "replace" ? { action: "replace", scope: p.scope, target: p.target ?? "", text: p.text, ...fields, ...was } : { action: p.action, scope: p.scope, target: p.target ?? "", ...was };
    return { paths: there, op, origin: p.origin };
  }
  return `Error: nothing waiting with id ${id}.`;
}

export function resolvePending(paths: MemoryPaths, id: string, accept: boolean, today: string, only?: Scope): string {
  const taken = takePending(paths, id, only);
  if (typeof taken === "string") return taken;
  return accept ? keep(taken.paths, taken.op, { today, origin: taken.origin, approved: true }) : "Dropped.";
}

const plainText = (e: Entry, scrub: Scrub = clean): string => {
  const found = scanText(e.text);
  return found.length ? `[hidden: ${found[0]}; ask the person to check the notes file]` : scrub(e.text);
};
const noteText = (e: Entry): string => `${plainText(e)}${e.origin === "web" && !scanText(e.text).length ? " (from a web page)" : ""}`;
const shown = (e: Entry): string => `- ${e.date}: ${noteText(e)}`;

const keywords = (t: string): Set<string> => new Set(terms(t).filter((w) => w.length >= 2));
const matched = (asked: ReadonlySet<string>, note: ReadonlySet<string>): number => [...asked].filter((a) => [...note].some((w) => alike(a, w))).length;

export function inReach(paths: MemoryPaths, touched: readonly string[]): MemoryPaths {
  const root = projectRoot(paths);
  if (!root) return paths;
  const folders = [...touched].reverse().flatMap((f) => touchedFolders(root, [root], [f]).reverse()).filter(readsNotesIn).map((dir) => join(dir, PROJECT_MEMORY));
  return { ...paths, folders: [...new Set([...folders, ...(paths.folders ?? [])])] };
}

interface Place { scope: Scope; file: string; near: number; held?: ((r: MemoryRecord) => boolean) | undefined }
const heldBy = (paths: MemoryPaths, scope: Scope, file: string): Place["held"] => (paths.trustedAt && !paths.trustedAt(dirname(file)) ? (r) => projectContent(paths, file, scope, r) : undefined);
const placesOf = (paths: MemoryPaths): Place[] => MEMORY_SCOPES.flatMap((scope, near) => filesOf(paths, scope).map((file) => ({ scope, file, near, held: heldBy(paths, scope, file) }))).reverse();
interface Parsed { record: MemoryRecord; entry: Entry; words: ReadonlySet<string> }
interface Held extends Parsed { position: number; row?: string; checked?: string }
interface Read { stamp: string; notes: Held[]; blocks: ReadonlyMap<string, readonly Parsed[]>; words: WordIndex; postings: ReadonlyMap<string, readonly number[]>; inScope: Map<Scope, Held[]> }
export const MOST_FILES_HELD = 64;
const NOTHING: Read = { stamp: "", notes: [], blocks: new Map(), words: new WordIndex([]), postings: new Map(), inScope: new Map() };
const held = new Map<string, Read>();

function stampOf(file: string): string | undefined {
  try { const s = statSync(file, { bigint: true }); return `${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`; } catch { return undefined; }
}

function readOf(file: string): Read {
  const stamp = stampOf(file);
  if (stamp === undefined) { held.delete(file); return NOTHING; }
  const known = held.get(file);
  if (known?.stamp === stamp) return known;
  const raw = settledText(file), now = stampOf(file) ?? stamp;
  const blocks = blocksOf(raw, known?.blocks ?? NOTHING.blocks);
  const notes = blocks.flatMap(([, parsed]) => parsed).map((n, position) => ({ ...n, position }));
  const postings = postingsOf(notes);
  const read: Read = { stamp: now, notes, blocks: new Map(blocks), words: new WordIndex(postings.keys()), postings, inScope: new Map() };
  held.delete(file);
  held.set(file, read);
  if (held.size > MOST_FILES_HELD) held.delete(held.keys().next().value!);
  return read;
}

function settledText(file: string): string {
  const raw = readNotes(file);
  if (!mayBeUnsettled(raw)) return raw;
  readRecords(file);
  return readNotes(file);
}

const parsedOf = (record: MemoryRecord): Parsed => { const entry = entryOf(record); return { record, entry, words: keywords(entry.text) }; };

function blocksOf(raw: string, before: ReadonlyMap<string, readonly Parsed[]>): [string, readonly Parsed[]][] {
  if (!RECORDS_FORMAT.test(raw)) return [[raw, recordFile(raw).records.filter(isActive).map(parsedOf)]];
  return recordBlocks(raw).blocks.map((block) => [block, before.get(block) ?? unfolded(settled(parseRecord(block))).filter(isActive).map(parsedOf)]);
}

function postingsOf(notes: readonly Held[]): Map<string, number[]> {
  const postings = new Map<string, number[]>();
  for (const note of notes) for (const word of note.words) { const list = postings.get(word) ?? []; list.push(note.position); postings.set(word, list); }
  return postings;
}

function heldIn(p: Place, read: Read = readOf(p.file)): Held[] {
  const mine = read.inScope.get(p.scope) ?? read.notes.filter((n) => belongs(p.scope, n.record));
  read.inScope.set(p.scope, mine);
  return p.held ? mine.filter((n) => !p.held!(n.record)) : mine;
}

function wordCounts(read: Read, asked: ReadonlySet<string>): Uint32Array {
  const counts = new Uint32Array(read.notes.length), countedFor = new Int32Array(read.notes.length).fill(-1);
  [...asked].forEach((word, turn) => {
    for (const same of read.words.alikeTo(word)) for (const position of read.postings.get(same) ?? []) if (countedFor[position] !== turn) { countedFor[position] = turn; counts[position]!++; }
  });
  return counts;
}
const activeIn = (p: Place): MemoryRecord[] => heldIn(p).map((n) => n.record);
const rowOfHeld = (n: Held): string => (n.row ??= shown(n.entry));
const usable = (paths: MemoryPaths, touched: readonly string[]) => { const root = projectRoot(paths); return (p: Place, r: MemoryRecord): boolean => p.scope !== "path" || (root !== undefined && matchedBy(root, touched, r.paths ?? [])); };

export const projectNotesFiles = (paths: MemoryPaths): string[] => [...new Set(MEMORY_SCOPES.flatMap((scope) => filesOf(paths, scope).filter((file) => existsSync(file) && recordsOf(scope, readRecords(file).records).some((r) => projectContent(paths, file, scope, r)))))];

export const noteTexts = (paths: MemoryPaths): string[] => placesOf(paths).flatMap((p) => activeIn(p).map((r) => entryOf(r).text));

type LiveRecord = MemoryRecord & { status: MemoryNote["status"] };

const itemOf = (r: LiveRecord, scope: Scope, uses: Record<string, number>, past: FileHistory, inFiles: boolean, scrub: Scrub): MemoryNote => {
  const e = entryOf(r), now = versionOf(r, 0, scrub), history = newestFirst([...(past.versions.get(r.id) ?? []).filter((v) => !sameVersion(v, now)), ...(past.lost.get(r.id) ?? [])]);
  return { id: r.id, scope, date: e.date, text: plainText(e, scrub), origin: e.origin, title: now.title, body: now.body, kind: r.kind, tags: r.tags, ...(r.evidence ? { evidence: scrub(r.evidence) } : {}), ...(r.paths?.length ? { paths: r.paths } : {}), ...(r.author ? { author: r.author } : {}), status: r.status, uses: uses[r.id] ?? 0, ...(history.length ? { history } : {}), ...(past.undoable === r.id ? { undoable: true as const } : {}), ...(inFiles ? { inFiles: true as const } : {}) };
};

interface Secrets { said: string; scrub: Scrub }
interface RetiredAt { at: string; item: MemoryRetired }
interface Shaped { shape: string; note: MemoryNote; hash: string }
interface Listed { stamp: string; said: string; live: MemoryNote[]; retired: RetiredAt[]; byRecord: ReadonlyMap<MemoryRecord, Shaped>; steps: StepVersions; version: string; paths: MemoryPaths; place: Place; related: readonly string[]; last?: LastChange }
interface LetGo { paths: MemoryPaths; place: Place; version: string; related: readonly string[] }
export interface NotesChange { place: string; scope: Scope; file: string; from: string; to: string; put: MemoryPut[]; gone: string[]; reset?: true }
const listed = new Map<string, Listed>();
const letGo = new Map<string, LetGo>();
const building = new Set<string>();
const notesHeard = new Set<(change: NotesChange) => void>();
const PLACE_ID_LENGTH = 12;
const MOST_PLACES_REMEMBERED = 16 * MOST_FILES_HELD;
const VERSION_LENGTH = 20;
const LIST_WORDS = {
  notTold: (why: string): string => `navvied: the notes changed, but the open lists were not told: ${why}`,
  letGo: (file: string): string => `more notes files are open than are held, first ${file}; each is checked again by its version when it is next read or written`,
  forgotten: (file: string): string => `notes files not open for long are no longer followed, first ${file}; a window that still shows one sees its next change when it next asks for the list`,
};

export const onNotesChanged = (hear: (change: NotesChange) => void): (() => void) => { notesHeard.add(hear); return () => { notesHeard.delete(hear); }; };
export const placeIdOf = (scope: Scope, file: string): string => digest(`${scope}\0${file}`).slice(0, PLACE_ID_LENGTH);
const relatedFiles = (paths: MemoryPaths, scope: Scope, file: string): string[] => { const ledger = PROJECT_SCOPES.has(scope) ? ledgerOf(paths) : undefined; return [file, useFile(file), undoFile(file), historyFile(file), ...(ledger ? [ledger] : [])]; };
const warned = (work: () => void): void => { try { work(); } catch (error) { process.emitWarning(LIST_WORDS.notTold(error instanceof Error ? error.message : String(error))); } };
const tellChange = (change: NotesChange): void => { for (const hear of notesHeard) warned(() => hear(change)); };

const secretsOnce = (): Secrets => { const secrets = secretsNow(); return { said: digest(secrets.join("\0")), scrub: (text) => clean(text, secrets) }; };
const listKey = (p: Place): string => `${p.scope}\0${p.file}`;
const listStamp = (paths: MemoryPaths, p: Place, said: string): string => [...relatedFiles(paths, p.scope, p.file).map(stampOf), isLink(p.file), whereOf(paths, p.file), said].join("|");
const historyShape = (past: FileHistory, id: string): string => { const versions = past.versions.get(id), lost = past.lost.get(id); return versions || lost ? digest(JSON.stringify([versions ?? null, lost ?? null])) : ""; };
const noteShape = (r: LiveRecord, uses: Record<string, number>, past: FileHistory, inFiles: boolean): string => `${uses[r.id] ?? 0}|${past.undoable === r.id}|${inFiles}|${historyShape(past, r.id)}`;
const shapedNote = (shape: string, note: MemoryNote): Shaped => ({ shape, note, hash: digest(JSON.stringify(note)) });
const placeVersionOf = (shaped: readonly Shaped[], last: LastChange | undefined): string => digest(`${last ? `${last.at}:${last.id}` : ""}\n${shaped.map((s) => s.hash).join("")}`).slice(0, VERSION_LENGTH);

const wantedFiles = new Map<string, number>();
const wantedDirs = new Map<string, number>();
const count = (counts: Map<string, number>, key: string, by: number): void => { const n = (counts.get(key) ?? 0) + by; if (n > 0) counts.set(key, n); else counts.delete(key); };
const want = (files: readonly string[] | undefined, by: 1 | -1): void => { for (const file of files ?? []) { count(wantedFiles, file, by); count(wantedDirs, dirname(file), by); } };
onNotesWanted((path) => wantedFiles.has(path) || wantedDirs.has(path));

function heldListing(key: string, now: Listed): Listed {
  want(listed.get(key)?.related ?? letGo.get(key)?.related, -1);
  want(now.related, 1);
  listed.delete(key);
  letGo.delete(key);
  listed.set(key, now);
  if (listed.size <= MOST_FILES_HELD) return now;
  const [oldKey, old] = listed.entries().next().value!;
  listed.delete(oldKey);
  letGo.set(oldKey, { paths: old.paths, place: old.place, version: old.version, related: old.related });
  saidOnce("index", LIST_WORDS.letGo(old.place.file));
  if (letGo.size <= MOST_PLACES_REMEMBERED) return now;
  const [forgotten, gone] = letGo.entries().next().value!;
  letGo.delete(forgotten);
  want(gone.related, -1);
  saidOnce("forgotten", LIST_WORDS.forgotten(gone.place.file));
  return now;
}

function listedPlace(paths: MemoryPaths, p: Place, secrets: Secrets): Listed {
  const key = listKey(p), known = listed.get(key);
  if (known && known.stamp === listStamp(paths, p, secrets.said)) return heldListing(key, known);
  building.add(key);
  try { return rebuilt(paths, p, secrets, key, known); } finally { building.delete(key); }
}

function rebuilt(paths: MemoryPaths, p: Place, secrets: Secrets, key: string, known: Listed | undefined): Listed {
  readRecords(p.file);
  const stamp = listStamp(paths, p, secrets.said), parsed = parsedFile(p.file), records = recordsOf(p.scope, parsed.file.records), same = known?.said === secrets.said ? known : undefined, scrub = secrets.scrub;
  const uses = usesOf(p.file), past = fileHistory(p.file, parsed.raw, scrub, same?.steps ?? new Map(), parsed.blocks), own = projectContentIn(paths, p.file, p.scope), byRecord = new Map<MemoryRecord, Shaped>();
  const shaped = liveRecords(records).map((r) => {
    const old = same?.byRecord.get(r), inFiles = own(r), shape = noteShape(r, uses, past, inFiles);
    const made = old?.shape === shape ? old : shapedNote(shape, itemOf(r, p.scope, uses, past, inFiles, scrub));
    byRecord.set(r, made);
    return made;
  });
  const live = shaped.map((s) => s.note), version = placeVersionOf(shaped, past.last);
  const retired = records.filter(isRetired).map((r) => ({ at: r.retiredAt ?? "", item: { id: r.id, scope: p.scope, file: p.file, title: scrub(r.title), body: scrub(r.body) } }));
  const related = relatedFiles(paths, p.scope, p.file), was = known?.version ?? letGo.get(key)?.version;
  watchNotes(related);
  const now = heldListing(key, { stamp, said: secrets.said, live, retired, byRecord, steps: past.steps, version, paths, place: p, related, ...(past.last ? { last: past.last } : {}) });
  if (was !== undefined && was !== version) tellChange({ place: placeIdOf(p.scope, p.file), scope: p.scope, file: p.file, from: was, to: version, ...changesSince(known, live) });
  return now;
}

const changesSince = (known: Listed | undefined, live: readonly MemoryNote[]): { put: MemoryPut[]; gone: string[]; reset?: true } => {
  const delta = known ? memoryDelta(known.live, live) : "reset";
  return delta === "reset" ? { put: [], gone: [], reset: true } : delta;
};

function placesTouched(files: ReadonlySet<string>): void {
  const secrets = secretsOnce();
  for (const [key, held] of [...listed, ...letGo]) if (!building.has(key) && held.related.some((f) => touches(files, f))) warned(() => { listedPlace(held.paths, held.place, secrets); });
}
onNotesTouched(placesTouched);

export const holdsPlace = (paths: MemoryPaths, scope: Scope, file: string): boolean => placesOf(paths).some((p) => p.scope === scope && p.file === file);

export const placeVersions = (paths: MemoryPaths): Record<string, string> => { const secrets = secretsOnce(); return Object.fromEntries(placesOf(paths).map((p) => [placeIdOf(p.scope, p.file), listedPlace(paths, p, secrets).version])); };

const placesIn = (paths: MemoryPaths, scope?: Scope): Place[] => placesOf(paths).filter((p) => !scope || p.scope === scope);

export const noteItems = (paths: MemoryPaths, scope?: Scope): MemoryNote[] => { const secrets = secretsOnce(); return placesIn(paths, scope).flatMap((p) => listedPlace(paths, p, secrets).live); };


const isRetired = (r: MemoryRecord): boolean => r.status === "retired";
const alreadyKept = (twin: MemoryRecord): string => `That is already remembered (${label(entryOf(twin))}).`;
const NOT_RETIRED = "Error: that note is not retired.";

const retired = (r: LiveRecord, today: string): MemoryRecord => ({ ...r, status: "retired", before: r.status, retiredAt: today });
function broughtBack(r: MemoryRecord): MemoryRecord {
  const { before, retiredAt: _at, ...rest } = r;
  return { ...rest, status: before ?? "active" };
}
function retiredEntry(scope: Scope, records: readonly MemoryRecord[], id: string): Entry | string {
  const r = recordsOf(scope, records).find((x) => x.id === id && isRetired(x));
  return r ? entryOf(r) : NOT_RETIRED;
}

export function retiredItems(paths: MemoryPaths, scope?: Scope): MemoryRetired[] {
  const secrets = secretsOnce(), all = placesIn(paths, scope).flatMap((p) => listedPlace(paths, p, secrets).retired);
  return all.map((x, order) => ({ ...x, order })).sort((a, b) => b.at.localeCompare(a.at) || b.order - a.order).slice(0, HISTORY_MOST).map((x) => x.item);
}

export const unretire = (paths: MemoryPaths, scope: Scope, id: string, file: string, who: MemoryWho): string => keepRecord(paths, { action: "unretire", scope, target: id, file }, who).said;

const hasOwnFile = (s: Scope): boolean => s !== "path";
export const memoryFiles = (paths: MemoryPaths, scope?: Scope): { scope: Scope; path: string }[] => [...MEMORY_SCOPES].reverse().filter((s) => hasOwnFile(s) && (!scope || s === scope)).flatMap((s) => filesOf(paths, s).map((path) => ({ scope: s, path })));

const HELD_ONLY_WHEN_KEPT: ReadonlySet<Scope> = new Set(["path"]);
export const memoryPlaces = (paths: MemoryPaths): Scope[] => MEMORY_SCOPES.filter((s) => filesOf(paths, s).length > 0 && (!HELD_ONLY_WHEN_KEPT.has(s) || noteItems(paths, s).length > 0));

export function listNotes(paths: MemoryPaths, scope?: Scope): string {
  const lines = placesOf(paths).filter((p) => !scope || p.scope === scope).flatMap((p) => activeIn(p).map((r) => ({ line: `- ${r.id} (${placeName(p.scope)}, ${entryOf(r).date}): ${noteText(entryOf(r))}`, framed: projectContent(paths, p.file, p.scope, r) })));
  const rows = [...lines.filter((l) => !l.framed).map((l) => l.line), ...(lines.some((l) => l.framed) ? [untrusted("project", `${MEMORY_IN_PROJECT_FILES}:\n${lines.filter((l) => l.framed).map((l) => l.line).join("\n")}`)] : [])];
  return rows.length ? rows.join("\n") : "No notes are kept yet.";
}

interface Candidate { place: Place; record: MemoryRecord; entry: Entry; held: Held; standing: boolean; words: number; like?: number; at: number; nearness: number; score: number }
interface Chosen extends Candidate { row: string }

function nearestFirst(all: readonly Candidate[]): Candidate[] {
  const groups = new Map<number, Candidate[]>();
  for (const n of all) { const group = groups.get(n.place.near) ?? []; group.push(n); groups.set(n.place.near, group); }
  const nearest = [...groups].sort(([a], [b]) => a - b).flatMap(([, group]) => (new Set(group.map((n) => n.place)).size > 1 ? group.sort((a, b) => b.at - a.at) : group.reverse()));
  nearest.forEach((n, at) => { n.nearness = at; });
  return nearest;
}

function byWords(nearest: readonly Candidate[]): Candidate[] {
  const buckets: Candidate[][] = [];
  for (const n of nearest) if (n.words > 0) (buckets[n.words] ??= []).push(n);
  return buckets.reverse().flat();
}

function* inOrder<T>(items: readonly T[], before: (a: T, b: T) => number): Generator<T> {
  const heap = [...items];
  const sink = (from: number): void => {
    for (let at = from, top = from; ; at = top) {
      for (const child of [2 * at + 1, 2 * at + 2]) if (child < heap.length && before(heap[child]!, heap[top]!) < 0) top = child;
      if (top === at) return;
      [heap[at], heap[top]] = [heap[top]!, heap[at]!];
    }
  };
  for (let at = (heap.length >> 1) - 1; at >= 0; at--) sink(at);
  while (heap.length) {
    const first = heap[0]!, last = heap.pop()!;
    if (heap.length) { heap[0] = last; sink(0); }
    yield first;
  }
}

function fitting(ranked: Iterable<Candidate>, budget: number, most: number, fresh: (n: Candidate) => boolean): Chosen[] {
  const chosen: Chosen[] = [];
  let used = 0;
  for (const n of ranked) {
    if (chosen.length >= most) break;
    if (!fresh(n)) continue;
    const row = rowOfHeld(n.held);
    if (used + row.length > budget && chosen.length) break;
    if (used + row.length > budget) continue;
    chosen.push({ ...n, row });
    used += row.length + 1;
  }
  return chosen;
}

export const PASSED_AS = "passed: ";
export const NOT_PROVEN = "Not proven by a project check that passed in this turn.";
export const PROVEN_BY = "Proven by: ";

export function proveTurnLessons(paths: MemoryPaths, since: number, check: string): number {
  let proven = 0;
  for (const file of files(paths).filter((f) => existsSync(pendingFile(f)))) lockedChange(pendingFile(file), () => {
    const list = pendingOf(file), waiting = (p: Pending): boolean => p.kind === "lesson" && !p.proof && p.at >= since && p.reason === NOT_PROVEN;
    if (!list.some(waiting)) return;
    proven += list.filter(waiting).length;
    writeAtomically(pendingFile(file), JSON.stringify(list.map((p) => (waiting(p) ? { ...p, proof: check, evidence: `${PASSED_AS}${check}`, reason: `${PROVEN_BY}${check}` } : p))));
  });
  return proven;
}
const today = (): string => new Date().toISOString().slice(0, 10);

function markStale(place: Place, record: MemoryRecord, source: NoteSource, paths: MemoryPaths): void {
  try {
    const { raw: was, file: records } = parsedFile(place.file), theirs = !projectContent(paths, place.file, place.scope, record), marked: MemoryRecord = { ...record, status: "stale" };
    replaceFile(place.file, was, printRecords({ ...records, records: records.records.map((r) => (r.id === record.id ? marked : r)) }), false, undefined, onRecord(record.id, record, marked));
    if (theirs) recordWritten(paths, place.file, place.scope, marked);
    if (pendingOf(place.file).some((p) => p.target === record.id)) return;
    const corrected = correctionOf(paths, place.scope, record), who: MemoryWho = { today: today(), origin: "self", source, stale: true };
    if (corrected) stage(place.file, { action: "replace", scope: place.scope, target: record.id, text: corrected, ...(record.evidence ? { evidence: record.evidence } : {}) }, corrected, who);
    else stage(place.file, { action: "forget", scope: place.scope, target: record.id }, clean(record.title), who);
  } catch (error) { process.emitWarning(STATE_WORDS.notMarkedStale(clean(record.title), error instanceof Error ? error.message : String(error))); }
}

export interface OutOfDate { file: string; id: string; title: string }

export const outOfDateToTell = (paths: MemoryPaths): OutOfDate[] => files(paths).filter((f) => existsSync(pendingFile(f))).flatMap((file) => {
  const records = readRecords(file).records;
  return pendingOf(file).flatMap((p) => { const record = p.stale && !p.told ? records.find((r) => r.id === p.target) : undefined; return record ? [{ file, id: p.id, title: clean(record.title) }] : []; });
});

export function toldOutOfDate(told: readonly OutOfDate[]): void {
  for (const file of new Set(told.map((t) => t.file))) {
    const ids = new Set(told.filter((t) => t.file === file).map((t) => t.id));
    lockedChange(pendingFile(file), () => { writeAtomically(pendingFile(file), JSON.stringify(pendingOf(file).map((p) => (ids.has(p.id) ? { ...p, told: true } : p)))); });
  }
}

function checkProofs(paths: MemoryPaths, place: Place, read: Read): void {
  for (const n of heldIn(place, read)) {
    if (!n.record.proof || projectContent(paths, place.file, place.scope, n.record)) continue;
    const seen = evidenceStamp(paths, place.scope, n.record.evidence);
    if (n.checked === seen) continue;
    n.checked = seen;
    if (!stillProven(paths, place.scope, n.record)) markStale(place, n.record, "file", paths);
  }
}

const nextTask = (): Promise<void> => new Promise((done) => setImmediate(done));

export async function readyMemory(paths: MemoryPaths, signal?: AbortSignal): Promise<void> {
  for (const place of placesOf(paths)) {
    await nextTask();
    if (signal?.aborted) return;
    checkProofs(paths, place, readOf(place.file));
  }
}

export interface MemoryReadiness { again(): void; close(): void }

export function keepMemoryReady(paths: () => MemoryPaths, failed: (error: unknown) => void): MemoryReadiness {
  const stop = new AbortController();
  let running: Promise<void> | undefined, wanted = false;
  const again = (): void => {
    if (stop.signal.aborted) return;
    if (running) { wanted = true; return; }
    running = readyMemory(paths(), stop.signal).catch(failed).finally(() => { running = undefined; if (wanted) { wanted = false; again(); } });
  };
  const mine = (): string[] => placesOf(paths()).flatMap((p) => relatedFiles(paths(), p.scope, p.file));
  let held = mine(), release = holdNotes(held);
  const hold = (): void => { const now = mine(); if (now.join("\0") === held.join("\0")) return; release(); held = now; release = holdNotes(now); };
  const stopHearing = onNotesTouched((touched) => { hold(); if (held.some((f) => touches(touched, f))) again(); });
  again();
  return { again: () => { hold(); again(); }, close: () => { stop.abort(); stopHearing(); release(); } };
}

export function staleByCommand(paths: MemoryPaths, command: string): void {
  const proof = `${PASSED_AS}${checkCommand(command)}`;
  for (const place of placesOf(paths).filter((p) => hasOwnFile(p.scope))) {
    for (const record of readRecords(place.file).records) if (record.status === "active" && record.evidence?.split(EVIDENCE_JOIN).some((e) => squeezed(e) === proof)) markStale(place, record, "tool", paths);
  }
}

const staleLine = (r: MemoryRecord): string => `Out of date: "${clean(r.title)}" (${clean(r.evidence ?? "")} changed since it was noted). Check it, then replace or forget it.`;
const STANDING_SCOPES: ReadonlySet<Scope> = new Set(["conversation", "path"]);

export function memoryText(kept: MemoryPaths, request: string, meaning?: ReadonlyMap<string, number>, small = false, touched: readonly string[] = []): string | undefined {
  const paths = inReach(kept, touched);
  const asked = keywords(request), places = placesOf(paths), fits = usable(paths, touched), countsOf = new Map<Read, Uint32Array>();
  const all: Candidate[] = places.flatMap((place) => {
    const read = readOf(place.file), counts = countsOf.get(read) ?? wordCounts(read, asked);
    countsOf.set(read, counts);
    return heldIn(place, read).filter((n) => fits(place, n.record)).map((n, at) => ({ place, record: n.record, entry: n.entry, held: n, standing: STANDING_KINDS.has(n.record.kind) || STANDING_SCOPES.has(place.scope), words: counts[n.position]!, like: meaning?.get(n.entry.text), at, nearness: 0, score: 0 }));
  });
  if (!all.length) return undefined;
  const stale: Candidate[] = [];
  const fresh = (n: Candidate): boolean => {
    if (projectContent(paths, n.place.file, n.place.scope, n.record) || stillProven(paths, n.place.scope, n.record)) return true;
    stale.push(n);
    markStale(n.place, n.record, "file", paths);
    return false;
  };
  const nearest = nearestFirst(all);
  const standing = fitting(nearest.filter((n) => n.standing), small ? SMALL_STANDING_BUDGET : STANDING_BUDGET, Infinity, fresh);
  const rest = all.filter((n) => !n.standing), restNearest = nearest.filter((n) => !n.standing);
  const lists = [byWords(restNearest), rest.filter((n) => n.like !== undefined).sort((a, b) => b.like! - a.like!)];
  for (const [n, score] of fuse(lists)) n.score = score;
  const ranked = function* (): Generator<Candidate> {
    yield* inOrder(restNearest.filter((n) => n.score > 0), (a, b) => b.score - a.score || a.nearness - b.nearness);
    yield* restNearest.filter((n) => n.score === 0);
  };
  const relevant = fitting(ranked(), small ? SMALL_NOTES_BUDGET : NOTES_BUDGET, small ? SMALL_NOTES_PER_TURN : NOTES_PER_TURN, fresh);
  const chosen = [...standing, ...relevant];
  for (const p of places) countUse(p.file, chosen.filter((n) => n.place === p).map((n) => n.entry.id));
  const chosenIn = (p: Place) => chosen.filter((n) => n.place === p).sort((a, b) => a.at - b.at);
  const framed = places.flatMap((p) => chosenIn(p).filter((n) => projectContent(paths, p.file, p.scope, n.record)));
  const blocks = [...places.flatMap((p) => { const mine = chosenIn(p).filter((n) => !framed.includes(n)); return mine.length ? [`# ${HEADINGS[p.scope]}\n${mine.map((n) => n.row).join("\n")}`] : []; }), ...(framed.length ? [untrusted("project", `# ${MEMORY_IN_PROJECT_FILES}\n${framed.map((n) => n.row).join("\n")}`)] : [])];
  const left = rest.length - relevant.length - stale.filter((n) => !n.standing).length;
  const more = left ? `(${left} more notes: Remember with action list shows them)` : "";
  return [blocks.join("\n\n"), ...stale.map((n) => staleLine(n.record)), more].filter(Boolean).join("\n") || undefined;
}


export const sharedRecords = (file: string): MemoryRecord[] => liveRecords(readRecords(file).records);

export function applyShared(file: string, upserts: readonly MemoryRecord[], removed: readonly string[], synced: (id: string) => string | undefined): void {
  lockedChange(file, () => {
    const { raw: was, file: records } = parsedFile(file);
    const gone = new Set(removed), changed = new Map(upserts.map((r) => [r.id, r]));
    const here = new Map(liveRecords(records.records).map((r) => [r.id, r]));
    const lost = lostTo(here, [...upserts.map((record) => ({ id: record.id, record })), ...removed.map((id) => ({ id }))], synced);
    const kept = records.records.filter((r) => !gone.has(r.id)).map((r) => changed.get(r.id) ?? r);
    const added = upserts.filter((r) => !records.records.some((o) => o.id === r.id));
    const next = printRecords({ ...records, records: [...kept, ...added] });
    if (next !== was) writeAtomically(file, next, { mode: "kept" });
    keepLost(file, lost);
  }, { mode: "kept" });
}

export function goneLost(paths: MemoryPaths): MemoryLost[] {
  const live = new Set(noteItems(paths, "user").map((n) => n.id));
  return paths.user ? newestFirst(lostVersions(paths.user).filter((l) => !live.has(l.id)).map((l) => lostVersionOf(l))) : [];
}

export function restoreLost(paths: MemoryPaths, id: string, at: number): string {
  const file = paths.user, lost = file ? lostVersions(file).findLast((l) => l.id === id && l.at === at) : undefined;
  if (!file || !lost) return "Error: that version is no longer in the history.";
  const { raw: was, file: records } = parsedFile(file), others = records.records.filter((r) => r.id !== id);
  const next = lost.how === "kept" ? others : records.records.some((r) => r.id === id) ? records.records.map((r) => (r.id === id ? lost.record : r)) : [...records.records, lost.record];
  try {
    const replaced = replaceFile(file, was, printRecords({ ...records, records: next }), true, { id, title: lost.record.title }, onRecord(id, records.records.find((r) => r.id === id), lost.how === "kept" ? undefined : lost.record));
    return "failed" in replaced ? replaced.failed : `${lost.how === "kept" ? "Forgotten" : "Brought back"}: ${lost.record.title}`;
  } catch (e) { return `Error: could not bring it back: ${e instanceof Error ? e.message : String(e)}`; }
}

export const memoryFolder = (project: string): string => join(project, ".navvied");

