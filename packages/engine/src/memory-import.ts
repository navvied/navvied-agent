import { existsSync, readFileSync, readdirSync, type Dirent } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { MemoryKind, MemoryScope } from "@navvied/protocol";
import { within, type Layer, type Refused } from "./instructions.ts";
import { keep, sortNotes, type MemoryPaths, type NewNote } from "./memory.ts";
import { BROUGHT_IN } from "./memory-records.ts";

export type ImportPart =
  | { reader: "facts"; dir: string }
  | { reader: "blocks"; file: string; kind: MemoryKind; scope: MemoryScope }
  | { reader: "entries"; file: string; delimiter: string; kind: MemoryKind; scope: MemoryScope }
  | { reader: "whole"; file: string; root?: string; title: string; kind: MemoryKind; scope: MemoryScope }
  | { reader: "agents"; dir: string; wholeKinds: Readonly<Record<string, MemoryKind>>; itemKinds: Readonly<Record<string, MemoryKind>> };

export interface Imported { title: string; body: string; kind: MemoryKind; scope: MemoryScope }
export interface ImportResult { added: number; already: number; refused: number; notRead: readonly Refused[] }

const INDEX_FILE = "MEMORY.md";
const FACT_TYPES: Readonly<Record<string, { kind: MemoryKind; scope: MemoryScope }>> = { user: { kind: "user", scope: "user" }, feedback: { kind: "instruction", scope: "user" }, project: { kind: "note", scope: "project" }, reference: { kind: "note", scope: "project" } };
const TITLE_MOST = 120;
const AGENT_MEMORY_DIR = "memory";
const SKILLS_DIR = "skills";
const FRONT_MATTER = /^---\n[\s\S]*?\n---\n?/;
const COMMENT = /<!--[\s\S]*?-->/g;
const HEADING = /^#{1,6}\s/;
const BULLET = /^(?:[-*+]|\d+[.)])\s+/;
const FENCE = /^\s*(```|~~~)/;

const text = (file: string): string | undefined => { try { return existsSync(file) ? readFileSync(file, "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n") : undefined; } catch { return undefined; } };
interface Reach { person: Layer; notRead: Refused[] }

const reachable = (reach: Reach, dir: string) => (file: string): boolean => {
  if (within(file, [dir, ...reach.person.roots]) !== undefined) return true;
  if (existsSync(file)) reach.notRead.push({ file, why: reach.person.why });
  return false;
};
const ownText = (reach: Reach, file: string, root: string = dirname(file)): string | undefined => (reachable(reach, root)(file) ? text(file) : undefined);
const tight = (t: string): string => t.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).join("\n");
const firstLine = (t: string): string => t.split("\n")[0]!.trim().slice(0, TITLE_MOST);

function fact(file: string): Imported | undefined {
  const raw = text(file);
  const m = raw && /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(raw);
  if (!m) return undefined;
  const field = (name: string): string | undefined => new RegExp(`^\\s*${name}:\\s*(.+)$`, "m").exec(m[1]!)?.[1]?.trim();
  const described = field("description") ?? field("name");
  const body = tight(m[2]!) || described;
  if (!described || !body) return undefined;
  const sort = FACT_TYPES[field("type") ?? ""] ?? FACT_TYPES.project!;
  return { title: firstLine(described), body, ...sort };
}

function blocks(part: Extract<ImportPart, { reader: "blocks" }>, reach: Reach): Imported[] {
  const raw = ownText(reach, part.file);
  if (!raw) return [];
  return raw.split(/^(?=#{2,3} )/m).flatMap((block) => {
    const head = /^#{2,3} (.+)\n?([\s\S]*)$/.exec(block);
    const body = head ? tight(head[2]!) : "";
    return head && body ? [{ title: firstLine(head[1]!), body, kind: part.kind, scope: part.scope }] : [];
  });
}

function itemsOf(raw: string): string[] {
  const found: string[] = [];
  let open: string[] = [], fenced = false;
  const close = (): void => { if (open.length) found.push(open.join("\n")); open = []; };
  for (const line of raw.replace(FRONT_MATTER, "").replace(COMMENT, "").split("\n")) {
    if (FENCE.test(line)) { if (!fenced) close(); open.push(line); fenced = !fenced; if (!fenced) close(); }
    else if (fenced) { if (line.trim()) open.push(line); }
    else if (!line.trim() || HEADING.test(line)) close();
    else if (BULLET.test(line)) { close(); open.push(line.replace(BULLET, "")); }
    else open.push(line.trim());
  }
  close();
  return found;
}

const itemised = (file: string, kind: MemoryKind): Imported[] => itemsOf(text(file) ?? "").map((body) => ({ title: firstLine(body), body, kind, scope: "user" }));

const entriesOf = (dir: string): Dirent[] => { try { return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { return []; } };

const markdownUnder = (dir: string): string[] => entriesOf(dir).flatMap((e) => {
  if (e.isDirectory()) return e.name.startsWith(".") || e.name === SKILLS_DIR ? [] : markdownUnder(join(dir, e.name));
  return e.name.endsWith(".md") && e.name !== INDEX_FILE ? [join(dir, e.name)] : [];
});

function agentMemory(part: Extract<ImportPart, { reader: "agents" }>, reach: Reach): Imported[] {
  return entriesOf(part.dir).flatMap((agent) => markdownUnder(join(part.dir, agent.name, AGENT_MEMORY_DIR))).filter(reachable(reach, part.dir)).flatMap((file) => {
    const name = basename(file, ".md"), whole = part.wholeKinds[name];
    if (!whole) return itemised(file, part.itemKinds[name] ?? "note");
    const body = tight((text(file) ?? "").replace(FRONT_MATTER, ""));
    return body ? [{ title: firstLine(body), body, kind: whole, scope: "user" as const }] : [];
  });
}

export function readPart(part: ImportPart, person: Layer, notRead: Refused[] = []): Imported[] {
  const reach: Reach = { person, notRead };
  if (part.reader === "facts") {
    if (!existsSync(part.dir)) return [];
    try { return readdirSync(part.dir).filter((f) => f.endsWith(".md") && f !== INDEX_FILE).sort().map((f) => join(part.dir, f)).filter(reachable(reach, part.dir)).flatMap((f) => fact(f) ?? []); } catch { return []; }
  }
  if (part.reader === "blocks") return blocks(part, reach);
  if (part.reader === "agents") return agentMemory(part, reach);
  const raw = ownText(reach, part.file, part.reader === "whole" ? part.root : undefined);
  if (!raw?.trim()) return [];
  if (part.reader === "whole") { const body = tight(raw.replace(FRONT_MATTER, "")); return body ? [{ title: part.title, body, kind: part.kind, scope: part.scope }] : []; }
  return raw.split(part.delimiter).map(tight).filter(Boolean).map((body) => ({ title: firstLine(body), body, kind: part.kind, scope: part.scope }));
}

const noteOf = (r: Imported): NewNote => ({ action: "add", scope: r.scope, text: r.body, title: r.title, kind: r.kind, evidence: BROUGHT_IN });
const sorted = (paths: MemoryPaths, parts: readonly ImportPart[], person: Layer, notRead: Refused[] = []) => sortNotes(paths, parts.flatMap((part) => readPart(part, person, notRead)).map(noteOf));

export const partsFresh = (paths: MemoryPaths, parts: readonly ImportPart[], person: Layer): number => sorted(paths, parts, person).fresh.length;

export function importParts(paths: MemoryPaths, parts: readonly ImportPart[], today: string, person: Layer): ImportResult {
  const notRead: Refused[] = [];
  const { fresh, already, refused } = sorted(paths, parts, person, notRead);
  const result: ImportResult = { added: 0, already, refused: refused + notRead.length, notRead };
  for (const note of fresh) {
    if (keep(paths, note, { today, origin: "import", approved: true }).startsWith("Remembered")) result.added++;
    else result.refused++;
  }
  return result;
}
