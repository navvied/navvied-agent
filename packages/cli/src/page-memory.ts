import { SkillBook, importParts, importSkills, goneLost, holdsPlace, keep, lastChange, memoryFiles, memoryPlaces, noteItems, partsFresh, placeVersions, personalLayer, recordText, restoreLost, retiredItems, skillsFresh, undoChange, unretire, type Layer, type NotesChange, type MemoryPaths } from "@navvied/engine";
import { IMPORT_SOURCES, type ImportPlace, type ImportSource } from "./presets.ts";
import { MEMORY_SCOPES, memoryCounts, memoryPageOf, type EngineEvent, type MemoryListAsk, type MemoryListHead, type MemoryNote, type MemoryExtract, type MemoryFields, type MemoryScope, type Result } from "@navvied/protocol";
import { loadConfig, pluginStatePath, saveMemoryExtract, skillLedgerPath, userSkillsDir, type Env } from "./config.ts";
import { ownedPlaces, type OwnedPlace } from "./memory-ui.ts";
import { PluginState, skillId } from "./plugins.ts";
import { notice } from "./review.ts";

type Event<T extends EngineEvent["ev"]> = Extract<EngineEvent, { ev: T }>;

export interface MemoryAt { paths: MemoryPaths; cwd: string; folder: string }

const placeNotes = (p: OwnedPlace) => noteItems(p.paths, p.scope);
const anythingKept = (at: MemoryAt): boolean => { for (const p of ownedPlaces(at.cwd, at.folder)) if (placeNotes(p).length) return true; return false; };

function listHead(at: MemoryAt, all: readonly MemoryNote[]): MemoryListHead {
  const undo = lastChange(at.paths), lost = goneLost(at.paths), retired = retiredItems(at.paths);
  return { counts: memoryCounts(all), files: memoryFiles(at.paths), places: memoryPlaces(at.paths), ...(undo ? { undo } : {}), ...(lost.length ? { lost } : {}), ...(retired.length ? { retired } : {}), exportable: all.length > 0 || anythingKept(at) };
}

export function memoryPage(at: MemoryAt, ask: MemoryListAsk = {}): Event<"memory.notes"> {
  const all = noteItems(at.paths), page = memoryPageOf(all, ask);
  return { ev: "memory.notes", ...page, versions: placeVersions(at.paths), ...(ask.scope ? { scope: ask.scope } : {}), ...(ask.find ? { find: ask.find } : {}), ...(ask.after ? { after: ask.after } : {}), ...listHead(at, all) };
}

export function laneChange(at: MemoryAt, change: NotesChange): Event<"memory.changed"> | undefined {
  if (!holdsPlace(at.paths, change.scope, change.file)) return undefined;
  const { scope: _scope, file: _file, ...told } = change;
  return { ev: "memory.changed", ...told, ...listHead(at, noteItems(at.paths)) };
}

const GONE: EngineEvent = { ev: "error", msg: "That note is gone." };
const said = (text: string): EngineEvent[] => [notice(text)];
const isHeld = (at: MemoryAt, id: string, scope: MemoryScope): boolean => noteItems(at.paths, scope).some((n) => n.id === id);

export const addNote = (at: MemoryAt, scope: MemoryScope, text: string, today: string, record: MemoryFields = {}): EngineEvent[] => said(keep(at.paths, { action: "add", scope, text, ...record }, { today, origin: "user" }));

export function changeNote(at: MemoryAt, change: { id: string; scope: MemoryScope; text?: string; record?: MemoryFields; to?: MemoryScope }, today: string): EngineEvent[] {
  if (!isHeld(at, change.id, change.scope)) return [GONE];
  return said(keep(at.paths, change.text === undefined ? { action: "forget", scope: change.scope, target: change.id } : { action: "replace", scope: change.scope, target: change.id, text: change.text, ...change.record, ...(change.to ? { to: change.to } : {}) }, { today, origin: "user" }));
}

export const retireNote = (at: MemoryAt, id: string, scope: MemoryScope, today: string): EngineEvent[] => (isHeld(at, id, scope) ? said(keep(at.paths, { action: "retire", scope, target: id }, { today, origin: "user" })) : [GONE]);

export const unretireNote = (at: MemoryAt, id: string, scope: MemoryScope, file: string, today: string): EngineEvent[] => said(unretire(at.paths, scope, id, file, { today, origin: "user" }));

export function undoNote(where: MemoryAt, id?: string, at?: number): EngineEvent[] {
  const r = undoChange(where.paths, id, at);
  return [r.undone ? { ev: "memory.undone", ...r.undone } : notice(r.said)];
}
export const restoreNote = (where: MemoryAt, id: string, at: number): EngineEvent[] => said(restoreLost(where.paths, id, at));

export function extractSetting(file: string, env: Env, mode?: MemoryExtract): Result<Event<"memory.extract">> {
  if (mode) {
    const saved = saveMemoryExtract(file, mode);
    return saved.ok ? { ok: true, value: { ev: "memory.extract", mode } } : saved;
  }
  const read = loadConfig(file, env);
  return read.ok ? { ok: true, value: { ev: "memory.extract", mode: read.value?.memory?.extract ?? "rules" } } : read;
}

const personOf = (place: ImportPlace): Layer => personalLayer(place.home, place.folder);

export interface SkillShelf { book: SkillBook; hold: (name: string) => void }

export function skillShelf(env: Env, folder: string): SkillShelf {
  const state = new PluginState(pluginStatePath(env));
  return { book: new SkillBook({ user: userSkillsDir(folder), ledger: skillLedgerPath(env) }), hold: (name) => state.set(skillId(name), false) };
}

const freshFrom = (s: ImportSource, place: ImportPlace, paths: MemoryPaths, shelf: SkillShelf): number => partsFresh(paths, s.parts(place), personOf(place)) + skillsFresh(shelf.book, s.skills(place), personOf(place), s);

export const importable = (place: ImportPlace, paths: MemoryPaths, shelf: SkillShelf): Event<"memory.importable"> => ({ ev: "memory.importable", items: IMPORT_SOURCES.map((s) => ({ id: s.id, name: s.name, count: freshFrom(s, place, paths, shelf) })).filter((s) => s.count > 0) });

const EXPORT_TITLES: Readonly<Record<MemoryScope, string>> = { conversation: "Conversation", team: "Team", folder: "Folder", path: "Matching files", user: "Every project", computer: "Every project on this computer", project: "This project", local: "This project, on this computer only" };
const FILE_KEY = /[^A-Za-z0-9-]+/g;

const exportFile = (p: OwnedPlace): { name: string; text: string }[] => {
  const items = placeNotes(p);
  const key = p.key?.replace(FILE_KEY, "-").replace(/^-+|-+$/g, "");
  return items.length ? [{ name: `navvied-memory-${p.scope}${key ? `-${key}` : ""}.md`, text: `# ${EXPORT_TITLES[p.scope]}${p.label ? ` ${p.label}` : ""}\n\n${items.map(recordText).join("")}` }] : [];
};

export const exportNotes = (place: Pick<ImportPlace, "cwd" | "folder">): Event<"memory.export"> => ({ ev: "memory.export", files: [...ownedPlaces(place.cwd, place.folder)].flatMap(exportFile) });

const skillWords = (n: number): string[] => (n ? [`${n} ${n === 1 ? "skill" : "skills"}, off until you turn ${n === 1 ? "it" : "them"} on`] : []);

export function importFrom(paths: MemoryPaths, place: ImportPlace, from: string, today: string, shelf: SkillShelf): EngineEvent[] {
  const source = IMPORT_SOURCES.find((s) => s.id === from);
  if (!source) return [{ ev: "error", msg: "There is nothing to bring in from there." }];
  const r = importParts(paths, source.parts(place), today, personOf(place));
  const k = importSkills(shelf.book, source.skills(place), personOf(place), source);
  k.added.forEach(shelf.hold);
  const already = r.already + k.already, refused = r.refused + k.refused;
  const parts = [...(r.added || !k.added.length ? [`${r.added} new`] : []), ...skillWords(k.added.length), ...(already ? [`${already} already known`] : []), ...(refused ? [`${refused} not kept`] : [])];
  return [notice(`Brought in from ${source.name}: ${parts.join(", ")}.`), importable(place, paths, shelf)];
}
