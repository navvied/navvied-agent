import { STATE_WORDS } from "@navvied/engine";
import { MEMORY_PAGE, MEMORY_PAGE_MOST, MEMORY_SEARCH, MEMORY_SHOW_MORE, heldChange, heldPage, memoryAsk, type MemoryHeld, type MemoryView, memoryPendingLine, memoryUnsupportedLine, pendingChoices, skillReviewCommand, waitingSkills, type SkillReviewItem, MEMORY_BRING_BACK, MEMORY_KIND_WORDS, MEMORY_PLACE_WORDS, MEMORY_STATUS_WORDS, MEMORY_WHERE, memoryPlaceChoices, memoryPlaceWord, type MemoryPlaceFilter, commaList, memoryGroups, memoryKinds, memoryMeta, memoryRetiredLine, memorySource, memoryRestoreWord, memoryTargets, memoryVersionLine, memoryVersionText, type EngineEvent, type MemoryFields, type PendingAction, type MemoryLost, type MemoryNote, type MemoryRetired, type MemoryScope, type MemoryVersion } from "@navvied/protocol";
import type { Choice } from "./io.ts";
import type { Link } from "./providers/link.ts";
import type { Kit, Live } from "./providers/kit.ts";

type Pending = Extract<EngineEvent, { ev: "memory.pending" }>;
type Done = Extract<EngineEvent, { ev: "memory.done" }>;
type Answer = Done | string;
export interface HubRow extends Choice { run(): Promise<void> }

export const pendingHint = (i: Pending["items"][number]): string => [memoryPendingLine(i), ...(i.unsupported?.length ? [memoryUnsupportedLine(i.unsupported)] : [])].join(". ");
type Remembered = Extract<EngineEvent, { ev: "memory.remembered" }>;
type Undoable = { id: string; at: number; title: string };
export const UNDO_REMEMBERED = "undo";
export const rememberedLine = (e: Remembered): string => `Remembered: ${e.title}${e.at !== undefined ? `   Undo: /memory ${UNDO_REMEMBERED}` : ""}`;
export const undoneLine = (l: Undoable): string => `Remembered: ${l.title}   Undone`;

export class RememberedLines {
  #lines: Undoable[] = [];
  hear(e: EngineEvent): Undoable | undefined {
    if (e.ev === "memory.remembered" && e.at !== undefined) this.#lines.push({ id: e.id, at: e.at, title: e.title });
    if (e.ev !== "memory.undone") return undefined;
    const at = this.#lines.findIndex((l) => l.id === e.id && l.at === e.at);
    return at < 0 ? undefined : this.#lines.splice(at, 1)[0];
  }
  latest(): Undoable | undefined { return this.#lines.at(-1); }
}

export async function undoRemembered(link: Link, lines: RememberedLines): Promise<string> {
  const last = lines.latest();
  if (!last) return "There is nothing to undo.";
  const got = await link.call("memory.done", { cmd: "memory.undo", id: last.id, at: last.at });
  return typeof got === "string" ? got : "";
}

export async function memoryHubRows(k: Kit): Promise<HubRow[]> {
  const mode = await k.link.call("memory.extract", { cmd: "memory.extract" });
  if (typeof mode === "string") return [];
  const now = await waitingNow(k);
  const on = mode.mode !== "off";
  const count = typeof now === "string" ? 0 : now.notes.length + now.skills.length;
  return [
    { label: `${on ? "on " : "off"}  Learn from conversations`, async run() { await k.link.call("memory.extract", { cmd: "memory.extract", mode: on ? "off" : "rules" }); } },
    { label: `Waiting for your OK${count ? `  ${count}` : ""}`, ...(count ? {} : { hint: on ? "Nothing is waiting." : "Learning is off." }), async run() { if (count) await waiting(k); } },
    { label: "Remembered", hint: "What navvied keeps from your conversations.", async run() { await remembered(k); } },
  ];
}

const choose = async (k: Kit, title: string, body: string, item: { compare?: true; comparing?: true; cost?: string }): Promise<PendingAction | undefined> => {
  const choices = pendingChoices(item);
  const at = await k.choose(title, title, choices.map(({ label }) => ({ label })), { body: [k.dim(body), ...(item.cost ? [k.dim(item.cost)] : [])] });
  return at === undefined ? undefined : choices[at]?.action;
};

export const answerPending = (k: Kit, item: Pending["items"][number]): Promise<PendingAction | undefined> => choose(k, item.text, pendingHint(item), item);

async function waitingNow(k: Kit): Promise<{ notes: Pending["items"]; skills: SkillReviewItem[] } | string> {
  const notes = await k.link.call("memory.pending", { cmd: "memory.pending" });
  if (typeof notes === "string") return notes;
  const review = await k.link.call("skill.review", { cmd: "skill.review" });
  return { notes: notes.items, skills: typeof review === "string" ? [] : waitingSkills(review.items) };
}

async function waiting(k: Kit): Promise<void> {
  for (;;) {
    const got = await waitingNow(k);
    if (typeof got === "string") { k.note.push(got); return; }
    const rows = [...got.notes.map((i) => ({ label: i.text, hint: pendingHint(i) })), ...got.skills.map((c) => ({ label: c.name, hint: MEMORY_KIND_WORDS.skill }))];
    if (!rows.length) return;
    const picked = await k.choose("Waiting for your OK", "Waiting for your OK", rows);
    if (picked === undefined) return;
    const note = got.notes[picked], skill = got.skills[picked - got.notes.length];
    if (note) { const action = await answerPending(k, note); if (action) await k.link.call("memory.pending", { cmd: "memory.pending", action, id: note.id }); }
    else if (skill) { const action = await choose(k, skill.name, MEMORY_KIND_WORDS.skill, skill); if (action) await k.link.call("skill.review", skillReviewCommand(skill.id, action)); }
  }
}

export async function memoryListed(link: Link, view: MemoryView, held?: MemoryHeld, size?: number): Promise<MemoryHeld | string> {
  const got = await link.call("memory.notes", { ...memoryAsk(view, held), ...(size ? { size } : {}) });
  if (typeof got === "string") return got;
  const merged = heldPage(held, got, view);
  return merged === "ask" ? memoryListed(link, view, undefined, size) : merged ?? held ?? STATE_WORDS.noAnswer;
}

class HeldNotes {
  held: MemoryHeld | undefined;
  said: string | undefined;
  #asked = 0;
  readonly #redraws = new Set<() => void>();
  constructor(private readonly link: Link) {}
  hear(e: EngineEvent): void {
    if (e.ev !== "memory.changed" || !this.held) return;
    const merged = heldChange(this.held, e);
    if (merged === "ask") { void this.#again(this.held).then(() => this.#redraw()); return; }
    this.held = merged;
    this.#redraw();
  }
  pushed(redraw: () => void): () => void { this.#redraws.add(redraw); return () => { this.#redraws.delete(redraw); }; }
  #redraw(): void { for (const redraw of this.#redraws) redraw(); }
  async #again(held: MemoryHeld): Promise<void> { this.said = await this.#listed(held.view, undefined, Math.min(Math.max(held.items.length, MEMORY_PAGE), MEMORY_PAGE_MOST)); }
  async #listed(view: MemoryView, after: MemoryHeld | undefined, size?: number): Promise<string | undefined> {
    const asked = ++this.#asked, got = await memoryListed(this.link, view, after, size);
    if (asked !== this.#asked) return undefined;
    if (typeof got === "string") return got;
    this.held = got;
    return undefined;
  }
  list(view: MemoryView, more = false): Promise<string | undefined> { this.said = undefined; return this.#listed(view, more ? this.held : undefined); }
  placeGone(): boolean { const scope = this.held?.view.scope; return scope !== undefined && !(this.held!.places ?? []).includes(scope); }
}

const EMPTY_HERE = "Nothing is remembered here yet.";
interface Row extends Choice { go(): Promise<Answer | undefined> }

const chipsLine = (n: MemoryNote): string => [MEMORY_KIND_WORDS[n.kind], ...n.tags, ...(n.status !== "active" ? [MEMORY_STATUS_WORDS[n.status]] : [])].join(", ");

export const rememberedText = (items: readonly MemoryNote[]): string =>
  memoryGroups(items).flatMap((g, i, all) => [...(all[i - 1]?.heading !== g.heading ? [g.heading] : []), ...(g.tag ? [`  ${g.tag}`] : []), ...g.items.map((n) => `${g.tag ? "    " : "  "}${n.title}`)]).join("\n");

const placeOf = (view: MemoryView): MemoryPlaceFilter => view.scope ?? "all";

function rememberedRows(k: Kit, notes: HeldNotes, held: MemoryHeld): Row[] {
  const undo = held.undo, view = held.view, places = held.places ?? [];
  const pickPlace = async (): Promise<string | undefined> => { const place = await pickOne(k, MEMORY_WHERE, memoryPlaceChoices(places), placeOf(view)); return place === undefined || place === placeOf(view) ? undefined : notes.list({ ...(place !== "all" ? { scope: place } : {}), ...(view.find ? { find: view.find } : {}) }); };
  const search = async (): Promise<string | undefined> => { const find = await k.text(MEMORY_SEARCH, k.frame(""), view.find ?? ""); return find === undefined ? undefined : notes.list({ ...(view.scope ? { scope: view.scope } : {}), ...(find.trim() ? { find: find.trim() } : {}) }); };
  return [
    { label: `${MEMORY_WHERE}: ${memoryPlaceWord(placeOf(view))}`, go: pickPlace },
    { label: view.find ? `${MEMORY_SEARCH}: ${view.find}` : MEMORY_SEARCH, go: search },
    ...(undo ? [{ label: `Undo: ${undo.title}`, hint: "Last change", go: () => k.link.call("memory.done", { cmd: "memory.undo", id: undo.id, at: undo.at }) }] : []),
    ...memoryGroups(held.items).flatMap((g) => g.items.map((n) => ({ label: n.title, hint: chipsLine(n), section: g.heading, ...(g.tag ? { subsection: g.tag } : {}), go: () => noteScreen(k, n, places) }))),
    ...(held.more ? [{ label: MEMORY_SHOW_MORE, go: () => notes.list(view, true) }] : []),
    ...(held.lost ?? []).map((l) => ({ label: memoryVersionText(l), hint: memoryVersionLine(l), section: HISTORY, go: () => bringBack(k, l) })),
    ...(held.retired ?? []).map((r) => ({ label: r.title, hint: memoryRetiredLine(r), section: HISTORY, go: () => unretire(k, r) })),
  ];
}

async function remembered(k: Kit): Promise<void> {
  const notes = new HeldNotes(k.link), stop = k.link.watch((e) => notes.hear(e));
  try {
    let said = await notes.list({}), at = 0;
    for (;;) {
      if (said) k.note.push(said);
      if (notes.held && notes.placeGone()) { const again = await notes.list(notes.held.view.find ? { find: notes.held.view.find } : {}); if (again) k.note.push(again); }
      const held = notes.held;
      if (!held) return;
      let rows = rememberedRows(k, notes, held);
      const shown = (): Live => { rows = rememberedRows(k, notes, notes.held ?? held); return { rows: rows.map(({ go: _go, ...row }) => row), body: [...(notes.said ? [notes.said] : []), ...(notes.held?.items.length ? [] : [EMPTY_HERE])] }; };
      const picked = await k.choose("Remembered", "Remembered", rows.map(({ go: _go, ...row }) => row), { at, ...(held.items.length ? {} : { body: [EMPTY_HERE] }), live: shown, pushed: (redraw) => notes.pushed(redraw) });
      if (picked === undefined) return;
      at = picked;
      const got = await rows[picked]!.go();
      said = typeof got === "string" ? got : undefined;
    }
  } finally { stop(); }
}

const noteBody = (n: MemoryNote): string[] => [
  ...(n.body !== n.title ? [n.body] : []),
  memoryMeta(n),
  chipsLine(n),
  ...(n.evidence ? [memorySource(n.evidence)] : []),
];

const HISTORY = "History";
type Action = "Edit" | "History" | "Undo" | "Retire" | "Forget" | "Back";
const actionsOf = (n: MemoryNote): Action[] => ["Edit", ...(n.history?.length ? ["History" as const] : []), ...(n.undoable ? ["Undo" as const] : []), "Retire", "Forget", "Back"];

async function noteScreen(k: Kit, n: MemoryNote, places: readonly MemoryScope[]): Promise<Answer | undefined> {
  for (;;) {
    const actions = actionsOf(n);
    const what = actions[await k.choose(n.title, n.title, actions.map((label) => ({ label })), { body: noteBody(n) }) ?? actions.length - 1];
    if (what === HISTORY) { const back = await history(k, (n.history ?? []).map((version) => ({ id: n.id, version }))); if (back === undefined) continue; return back; }
    if (what === "Edit") { const done = await edit(k, n, places); if (done === undefined) continue; return done; }
    if (what === "Undo") return k.link.call("memory.done", { cmd: "memory.undo", id: n.id });
    if (what === "Retire" || what === "Forget") return k.link.call("memory.done", { cmd: what === "Retire" ? "memory.retire" : "memory.forget", id: n.id, scope: n.scope });
    return undefined;
  }
}

async function history(k: Kit, versions: readonly { id: string; version: MemoryVersion }[]): Promise<Answer | undefined> {
  const picked = await k.choose(HISTORY, HISTORY, versions.map(({ version }) => ({ label: memoryVersionText(version), hint: memoryVersionLine(version) })));
  const chosen = picked === undefined ? undefined : versions[picked];
  return chosen?.version.lost ? bringBack(k, { ...chosen.version, id: chosen.id, lost: chosen.version.lost }) : undefined;
}

async function bringBack(k: Kit, l: MemoryLost): Promise<Answer | undefined> {
  const what = await k.choose(l.title, l.title, [{ label: memoryRestoreWord(l.lost) }, { label: "Back" }], { body: [memoryVersionText(l), k.dim(memoryVersionLine(l))] });
  return what === 0 ? k.link.call("memory.done", { cmd: "memory.restore", id: l.id, at: l.at }) : undefined;
}

async function unretire(k: Kit, r: MemoryRetired): Promise<Answer | undefined> {
  const what = await k.choose(r.title, r.title, [{ label: MEMORY_BRING_BACK }, { label: "Back" }], { body: [...(r.body !== r.title ? [r.body] : []), k.dim(memoryRetiredLine(r))] });
  return what === 0 ? k.link.call("memory.done", { cmd: "memory.unretire", id: r.id, scope: r.scope, file: r.file }) : undefined;
}

async function pickOne<T extends string>(k: Kit, title: string, choices: readonly (readonly [T, string])[], now: T): Promise<T | undefined> {
  const at = await k.choose(title, title, choices.map(([, label]) => ({ label })), { at: Math.max(0, choices.findIndex(([id]) => id === now)) });
  return at === undefined ? undefined : choices[at]?.[0];
}
const worded = <T extends string>(items: readonly T[], words: Readonly<Record<T, string>>): (readonly [T, string])[] => items.map((i) => [i, words[i]] as const);

async function edit(k: Kit, n: MemoryNote, places: readonly MemoryScope[]): Promise<Answer | undefined> {
  const title = await k.text("Title", k.frame(""), n.title);
  if (!title) return undefined;
  const text = await k.text("What to remember", k.frame(""), n.body);
  if (!text) return undefined;
  const kind = await pickOne(k, "Kind", worded(memoryKinds(n.kind), MEMORY_KIND_WORDS), n.kind);
  if (!kind) return undefined;
  const to = await pickOne(k, MEMORY_WHERE, worded(memoryTargets(places), MEMORY_PLACE_WORDS), n.scope);
  if (!to) return undefined;
  const paths = to === "path" ? await k.text("Files", k.frame(""), (n.paths ?? []).join(", ")) : "";
  if (paths === undefined) return undefined;
  const tags = await k.text("Tags", k.frame(""), n.tags.join(", "));
  if (tags === undefined) return undefined;
  const record: MemoryFields = { title, kind, tags: commaList(tags), ...(to === "path" ? { paths: commaList(paths) } : {}) };
  return k.link.call("memory.done", { cmd: "memory.edit", id: n.id, scope: n.scope, text, ...(to !== n.scope ? { to } : {}), record });
}

