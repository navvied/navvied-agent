import { changeIfPossible, isText, listOf, lockedChange, mapOf, optional, readState, shaped, writeAtomically } from "@navvied/engine";

export interface ChosenModel { entry: string; variant?: string }
export interface SessionMeta { titles: Record<string, string>; models: Record<string, ChosenModel>; pinned: string[]; removed: string[]; archived: string[]; unread: string[]; done: string[]; skipped: string[] }

const MOST_REMOVED = 500;

const texts = optional(listOf(isText));
const holdsMeta = shaped({ titles: optional(mapOf(isText)), models: optional(mapOf(shaped({ entry: isText, variant: optional(isText) }))), pinned: texts, removed: texts, archived: texts, unread: texts, done: texts, skipped: texts });

export const SESSIONS_META_FILE = "sessions-meta.json";

export const removedAmong = (meta: SessionMeta, ids: readonly string[]): string[] => { const removed = new Set(meta.removed); return ids.filter((id) => removed.has(id)); };

export class SessionMetaFile {
  constructor(private readonly path: string) {}

  read(): SessionMeta {
    const { titles = {}, models = {}, pinned = [], removed = [], archived = [], unread = [], done = [], skipped = [] } = readState<Partial<SessionMeta>>(this.path, holdsMeta) ?? {};
    return { titles, models, pinned, removed, archived, unread, done, skipped };
  }

  update(change: (meta: SessionMeta) => void): SessionMeta {
    return lockedChange(this.path, () => this.#keep(change));
  }

  mark(change: (meta: SessionMeta) => void): void {
    changeIfPossible(this.path, () => { this.#keep(change); });
  }

  #keep(change: (meta: SessionMeta) => void): SessionMeta {
    const meta = this.#changed(change);
    writeAtomically(this.path, JSON.stringify({ version: 1, ...meta }));
    return meta;
  }

  #changed(change: (meta: SessionMeta) => void): SessionMeta {
    const meta = this.read();
    change(meta);
    meta.removed = meta.removed.slice(-MOST_REMOVED);
    meta.unread = meta.unread.slice(-MOST_REMOVED);
    meta.done = meta.done.slice(-MOST_REMOVED);
    meta.skipped = meta.skipped.slice(-MOST_REMOVED);
    return meta;
  }
}
