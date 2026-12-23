import { importParts, keep, noteItems, partsFound, type MemoryPaths } from "@navvied/engine";
import { IMPORT_SOURCES, type ImportPlace } from "./presets.ts";
import { MEMORY_SCOPES, type EngineEvent, type MemoryExtract, type MemoryFields, type MemoryScope, type Result } from "@navvied/protocol";
import { loadConfig, saveMemoryExtract, type Env } from "./config.ts";
import { notice } from "./review.ts";

type Event<T extends EngineEvent["ev"]> = Extract<EngineEvent, { ev: T }>;

export const memoryNotes = (paths: MemoryPaths, scope?: MemoryScope): Event<"memory.notes"> => {
  const files: { scope: MemoryScope; path: string }[] = [];
  for (const s of scope ? [scope] : MEMORY_SCOPES) {
    const file = paths[s];
    if (file) files.push({ scope: s, path: file });
  }
  return { ev: "memory.notes", items: noteItems(paths, scope), files };
};

export function addNote(paths: MemoryPaths, scope: MemoryScope, text: string, today: string, record: MemoryFields = {}): EngineEvent[] {
  return [notice(keep(paths, { action: "add", scope, text, ...record }, { today, origin: "user" })), memoryNotes(paths)];
}

export function changeNote(paths: MemoryPaths, change: { id: string; scope: MemoryScope; text?: string; record?: MemoryFields; to?: MemoryScope }, today: string): EngineEvent[] {
  if (!noteItems(paths, change.scope).some((n) => n.id === change.id)) return [{ ev: "error", msg: "That note is gone." }, memoryNotes(paths)];
  const said = keep(paths, change.text === undefined ? { action: "forget", scope: change.scope, target: change.id } : { action: "replace", scope: change.scope, target: change.id, text: change.text, ...change.record, ...(change.to ? { to: change.to } : {}) }, { today, origin: "user" });
  return [notice(said), memoryNotes(paths)];
}

export function extractSetting(file: string, env: Env, mode?: MemoryExtract): Result<Event<"memory.extract">> {
  if (mode) {
    const saved = saveMemoryExtract(file, mode);
    return saved.ok ? { ok: true, value: { ev: "memory.extract", mode } } : saved;
  }
  const read = loadConfig(file, env);
  return read.ok ? { ok: true, value: { ev: "memory.extract", mode: read.value?.memory?.extract ?? "rules" } } : read;
}

export const importable = (place: ImportPlace): Event<"memory.importable"> => ({ ev: "memory.importable", items: IMPORT_SOURCES.map((s) => ({ id: s.id, name: s.name, count: partsFound(s.parts(place)) })).filter((s) => s.count > 0) });

export function importFrom(paths: MemoryPaths, place: ImportPlace, from: string, today: string): EngineEvent[] {
  const source = IMPORT_SOURCES.find((s) => s.id === from);
  if (!source) return [{ ev: "error", msg: "There is nothing to bring in from there." }];
  const r = importParts(paths, source.parts(place), today);
  const parts = [`${r.added} new`, ...(r.already ? [`${r.already} already known`] : []), ...(r.refused ? [`${r.refused} not kept`] : [])];
  return [notice(`Brought in from ${source.name}: ${parts.join(", ")}.`), memoryNotes(paths), importable(place)];
}

