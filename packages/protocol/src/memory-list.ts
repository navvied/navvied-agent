import type { EngineEvent, MemoryListHead, MemoryNote, MemoryPut, MemoryScope } from "./types.ts";

export const MEMORY_PAGE = 50;
export const MEMORY_FIND_MOST = 200;
export const MEMORY_KEY_MOST = 200;
export const MEMORY_PAGE_MOST = 500;

export type MemoryPage = Extract<EngineEvent, { ev: "memory.notes" }>;
export type MemoryChange = Extract<EngineEvent, { ev: "memory.changed" }>;
export type MemoryView = { scope?: MemoryScope; find?: string };
export type MemoryListAsk = MemoryView & { after?: string; from?: number; size?: number };
export type MemoryDelta = { put: MemoryPut[]; gone: string[] } | "reset";
export interface MemoryHeld extends MemoryListHead { items: MemoryNote[]; more: boolean; view: MemoryView; versions: Readonly<Record<string, string>> }

export const noteKey = (n: { scope: MemoryScope; id: string }): string => `${n.scope}:${n.id}`;

const WORD = /[\p{L}\p{N}]+/gu;
const MARKS = /\p{M}/gu;
const wordsOf = (text: string): string[] => text.normalize("NFD").replace(MARKS, "").toLowerCase().match(WORD) ?? [];
const startsAWord = (have: readonly string[]) => (asked: string): boolean => have.some((w) => w.startsWith(asked));
const memoryFinder = (find: string | undefined): ((n: MemoryNote) => boolean) => {
  const asked = find ? wordsOf(find) : [];
  return asked.length ? (n) => asked.every(startsAWord(wordsOf(`${n.title}\n${n.body}\n${n.tags.join("\n")}`))) : () => true;
};
export const memoryMatches = (n: MemoryNote, find: string | undefined): boolean => memoryFinder(find)(n);
const inView = (view: MemoryView): ((n: MemoryNote) => boolean) => { const found = memoryFinder(view.find); return (n) => (!view.scope || n.scope === view.scope) && found(n); };
const sameView = (a: MemoryView, b: MemoryView): boolean => (a.scope ?? "") === (b.scope ?? "") && (a.find ?? "") === (b.find ?? "");
export const memoryAsk = (view: MemoryView, held?: MemoryHeld): { cmd: "memory.list" } & MemoryListAsk => {
  const last = held && sameView(held.view, view) ? held.items.at(-1) : undefined;
  return { cmd: "memory.list", ...(view.scope ? { scope: view.scope } : {}), ...(view.find ? { find: view.find } : {}), ...(last ? { after: noteKey(last), from: held!.items.length } : {}) };
};

export function memoryCounts(items: readonly MemoryNote[]): Partial<Record<MemoryScope, number>> {
  const counts: Partial<Record<MemoryScope, number>> = {};
  for (const n of items) counts[n.scope] = (counts[n.scope] ?? 0) + 1;
  return counts;
}

export function memoryPageOf(all: readonly MemoryNote[], ask: MemoryListAsk): { items: MemoryNote[]; more: boolean } {
  const shown = ask.scope || ask.find ? all.filter(inView(ask)) : all;
  const found = ask.after === undefined ? -1 : shown.findIndex((n) => noteKey(n) === ask.after);
  const start = ask.after === undefined ? 0 : found >= 0 ? found + 1 : Math.min(ask.from ?? 0, shown.length);
  const size = Math.min(ask.size ?? MEMORY_PAGE, MEMORY_PAGE_MOST);
  return { items: shown.slice(start, start + size), more: start + size < shown.length };
}

const sameNote = (a: MemoryNote | undefined, b: MemoryNote): boolean => a === b || (a !== undefined && JSON.stringify(a) === JSON.stringify(b));
const sameOrder = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((k, i) => k === b[i]);

export function memoryDelta(before: readonly MemoryNote[], after: readonly MemoryNote[]): MemoryDelta {
  const was = new Map(before.map((n) => [noteKey(n), n])), now = new Set(after.map(noteKey));
  const gone = [...was.keys()].filter((k) => !now.has(k));
  const changed = new Set(after.filter((n) => !sameNote(was.get(noteKey(n)), n)).map(noteKey));
  if (changed.size + gone.length > MEMORY_PAGE) return "reset";
  const untouched = (n: MemoryNote): boolean => !changed.has(noteKey(n));
  if (!sameOrder(before.filter((n) => now.has(noteKey(n)) && untouched(n)).map(noteKey), after.filter(untouched).filter((n) => was.has(noteKey(n))).map(noteKey))) return "reset";
  const put: MemoryPut[] = [];
  let last: string | undefined;
  for (const n of after) {
    const key = noteKey(n);
    if (changed.has(key)) put.push({ note: n, ...(last ? { after: last } : {}) });
    last = key;
  }
  return { put, gone };
}

const headOf = (h: MemoryListHead): MemoryListHead => ({ counts: h.counts, exportable: h.exportable, ...(h.files ? { files: h.files } : {}), ...(h.places ? { places: h.places } : {}), ...(h.undo ? { undo: h.undo } : {}), ...(h.lost ? { lost: h.lost } : {}), ...(h.retired ? { retired: h.retired } : {}) });
const viewOf = (p: MemoryPage): MemoryView => ({ ...(p.scope ? { scope: p.scope } : {}), ...(p.find ? { find: p.find } : {}) });

const sameVersions = (a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean => Object.keys(b).every((place) => a[place] === b[place]);

export function heldPage(held: MemoryHeld | undefined, page: MemoryPage, wanted: MemoryView): MemoryHeld | "ask" | undefined {
  const view = viewOf(page);
  if (!sameView(view, wanted)) return held;
  const adds = Boolean(page.after && held && sameView(held.view, view));
  if (adds && !sameVersions(held!.versions, page.versions)) return "ask";
  const kept = adds ? held!.items : [];
  const known = new Set(kept.map(noteKey));
  return { ...headOf(page), view, more: page.more, versions: page.versions, items: [...kept, ...page.items.filter((n) => !known.has(noteKey(n)))] };
}

const placeStart = (items: readonly MemoryNote[], scope: MemoryScope): number => (scope === "folder" ? -1 : items.findIndex((n) => n.scope === scope));

function placed(items: MemoryNote[], p: MemoryPut, more: boolean): boolean {
  if (p.after !== undefined) {
    const before = items.findIndex((n) => noteKey(n) === p.after);
    if (before >= 0) items.splice(before + 1, 0, p.note);
    return before >= 0 || more;
  }
  const start = placeStart(items, p.note.scope), first = !more && !items.length;
  if (start >= 0) items.splice(start, 0, p.note);
  else if (first) items.push(p.note);
  return start >= 0 || first;
}

export function heldChange(held: MemoryHeld, change: MemoryChange): MemoryHeld | "ask" {
  const have = held.versions[change.place];
  if (have === change.to) return held;
  if (change.reset || have !== change.from) return "ask";
  const view = held.view, shown = inView(view), keys = new Set(held.items.map(noteKey)), versions = { ...held.versions, [change.place]: change.to };
  if (view.find) return change.gone.some((k) => keys.has(k)) || change.put.some((p) => keys.has(noteKey(p.note)) || shown(p.note)) ? "ask" : { ...held, ...headOf(change), versions };
  const drop = new Set([...change.gone, ...change.put.map((p) => noteKey(p.note))]);
  const items = held.items.filter((n) => !drop.has(noteKey(n)));
  for (const p of change.put.filter((x) => shown(x.note))) if (!placed(items, p, held.more)) return "ask";
  return { ...headOf(change), view, more: held.more, versions, items };
}
