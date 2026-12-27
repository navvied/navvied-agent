import { hideInItems, hideSecrets, listSessions, readSession, type ForeignSession, type Refused, type SessionPart, type SessionRef } from "@navvied/engine";
import { IMPORT_SOURCES, type ImportPlace, type ImportSource } from "./presets.ts";

export const IMPORT_BATCH = 200;

const nextTurn = (): Promise<void> => new Promise((done) => { setImmediate(done); });

export interface Keeper {
  has(id: string): boolean;
  keep(id: string, session: ForeignSession, from: string): boolean;
  skip(id: string): void;
}

export interface SessionsImported { name: string; added: number; notKept: number; notRead: readonly Refused[] }

type Found = { part: SessionPart; ref: SessionRef };
const withSessions = (s: ImportSource): s is ImportSource & { sessions: NonNullable<ImportSource["sessions"]> } => s.sessions !== undefined;
const found = (source: ImportSource & { sessions: NonNullable<ImportSource["sessions"]> }, place: ImportPlace, notRead: Refused[] = []): Found[] =>
  source.sessions(place).flatMap((part) => listSessions(part, notRead).map((ref) => ({ part, ref })));

export const importableSessions = (place: ImportPlace, keeper: Pick<Keeper, "has">): { id: string; name: string; count: number }[] =>
  IMPORT_SOURCES.filter(withSessions).flatMap((s) => {
    const count = found(s, place).filter(({ ref }) => !keeper.has(ref.id)).length;
    return count ? [{ id: s.id, name: s.name, count }] : [];
  });

type Counted = { added: number; notKept: number };

async function importBatch(batch: readonly Found[], keeper: Keeper, from: string): Promise<Counted> {
  const counted: Counted = { added: 0, notKept: 0 };
  for (const { part, ref } of batch) {
    await nextTurn();
    if (keeper.has(ref.id)) continue;
    const session = readSession(part, ref);
    if (!session) { keeper.skip(ref.id); counted.notKept++; continue; }
    if (keeper.keep(ref.id, { ...session, ...(session.title ? { title: hideSecrets(session.title) } : {}), items: hideInItems(session.items) }, from)) counted.added++;
    else counted.notKept++;
  }
  return counted;
}

export async function importSessions(place: ImportPlace, from: string, keeper: Keeper): Promise<SessionsImported | undefined> {
  const source = IMPORT_SOURCES.filter(withSessions).find((s) => s.id === from);
  if (!source) return undefined;
  const notRead: Refused[] = [];
  const fresh = found(source, place, notRead).filter(({ ref }) => !keeper.has(ref.id));
  const total: Counted = { added: 0, notKept: notRead.length };
  for (let at = 0; at < fresh.length; at += IMPORT_BATCH) {
    const done = await importBatch(fresh.slice(at, at + IMPORT_BATCH), keeper, source.name);
    total.added += done.added;
    total.notKept += done.notKept;
  }
  return { name: source.name, ...total, notRead };
}
