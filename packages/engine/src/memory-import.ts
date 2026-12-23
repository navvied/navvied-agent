import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { MemoryKind, MemoryScope } from "@navvied/protocol";
import { keep, type MemoryPaths } from "./memory.ts";

export type ImportPart =
  | { reader: "facts"; dir: string }
  | { reader: "blocks"; file: string; kind: MemoryKind; scope: MemoryScope }
  | { reader: "entries"; file: string; delimiter: string; kind: MemoryKind; scope: MemoryScope }
  | { reader: "whole"; file: string; title: string; kind: MemoryKind; scope: MemoryScope };

export interface Imported { title: string; body: string; kind: MemoryKind; scope: MemoryScope; source: string }
export interface ImportResult { added: number; already: number; refused: number }

const INDEX_FILE = "MEMORY.md";
const FACT_TYPES: Readonly<Record<string, { kind: MemoryKind; scope: MemoryScope }>> = { user: { kind: "user", scope: "user" }, feedback: { kind: "instruction", scope: "user" }, project: { kind: "note", scope: "project" }, reference: { kind: "note", scope: "project" } };
const TITLE_MOST = 120;

const text = (file: string): string | undefined => { try { return existsSync(file) ? readFileSync(file, "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n") : undefined; } catch { return undefined; } };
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
  return { title: firstLine(described), body, ...sort, source: file };
}

function blocks(part: Extract<ImportPart, { reader: "blocks" }>): Imported[] {
  const raw = text(part.file);
  if (!raw) return [];
  return raw.split(/^(?=#{2,3} )/m).flatMap((block) => {
    const head = /^#{2,3} (.+)\n?([\s\S]*)$/.exec(block);
    const body = head ? tight(head[2]!) : "";
    return head && body ? [{ title: firstLine(head[1]!), body, kind: part.kind, scope: part.scope, source: part.file }] : [];
  });
}

export function readPart(part: ImportPart): Imported[] {
  if (part.reader === "facts") {
    if (!existsSync(part.dir)) return [];
    try { return readdirSync(part.dir).filter((f) => f.endsWith(".md") && f !== INDEX_FILE).sort().flatMap((f) => fact(join(part.dir, f)) ?? []); } catch { return []; }
  }
  if (part.reader === "blocks") return blocks(part);
  const raw = text(part.file);
  if (!raw?.trim()) return [];
  if (part.reader === "whole") return [{ title: part.title, body: tight(raw), kind: part.kind, scope: part.scope, source: part.file }];
  return raw.split(part.delimiter).map(tight).filter(Boolean).map((body) => ({ title: firstLine(body), body, kind: part.kind, scope: part.scope, source: part.file }));
}

export const partsFound = (parts: readonly ImportPart[]): number => parts.reduce((n, p) => n + readPart(p).length, 0);

export function importParts(paths: MemoryPaths, parts: readonly ImportPart[], today: string): ImportResult {
  const result: ImportResult = { added: 0, already: 0, refused: 0 };
  for (const r of parts.flatMap(readPart)) {
    const said = keep(paths, { action: "add", scope: r.scope, text: r.body, title: r.title, kind: r.kind, evidence: `imported from ${r.source}` }, { today, origin: "user" });
    if (said.startsWith("Remembered")) result.added++;
    else if (said.startsWith("That is already remembered")) result.already++;
    else result.refused++;
  }
  return result;
}
