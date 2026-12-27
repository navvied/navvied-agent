import { createHash } from "node:crypto";
import { basename } from "node:path";
import { SkillBook, compareCost, comparePending, compareRuns, compareSkill, pendingEvent, pendingNotes, type CompareChange, type MemoryPaths, type Pack, type SkillInfo } from "@navvied/engine";
import type { EngineEvent, MemoryPendingItem } from "@navvied/protocol";
import { PROJECT_ROW } from "@navvied/protocol/project-words";
import { packTrustKey, packsWaiting } from "./plugins.ts";
import { FOLDER_ITEM, type ProjectTrust } from "./project-trust.ts";

const HELD_KEY_LENGTH = 16;

export interface Review {
  cwd: string;
  chat?: true;
  memory: MemoryPaths;
  book: SkillBook;
  trust: ProjectTrust;
  skills: () => SkillInfo[];
  packs?: () => Pack[];
  teamNotes?: () => MemoryPendingItem[];
  compare?: CompareChange;
  estimates?: true;
  running?: Comparisons;
  lane?: string;
}

export const COMPARISONS_END_MS = 15_000;

interface Running { stop: AbortController; lane?: string; item?: MemoryPendingItem; done: Promise<unknown> }

export class Comparisons {
  readonly #running = new Map<string, Running>();
  comparing(id: string): boolean { const r = this.#running.get(id); return r !== undefined && !r.stop.signal.aborted; }
  shown(lane?: string): MemoryPendingItem[] { return [...this.#running.values()].filter((r) => r.lane === lane).flatMap((r) => (r.item ? [r.item] : [])); }
  run<T>(id: string, work: (signal: AbortSignal) => Promise<T>, o: { lane?: string; item?: MemoryPendingItem } = {}): Promise<T> | undefined {
    if (this.#running.has(id)) return undefined;
    const stop = new AbortController();
    const done = work(stop.signal).finally(() => { this.#running.delete(id); });
    this.#running.set(id, { stop, done, ...(o.lane !== undefined ? { lane: o.lane } : {}), ...(o.item ? { item: o.item } : {}) });
    return done;
  }
  stop(id: string): boolean { const r = this.#running.get(id); r?.stop.abort(); return r !== undefined; }
  async stopAll(mostMs = COMPARISONS_END_MS): Promise<void> {
    const running = [...this.#running.values()];
    for (const r of running) r.stop.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.allSettled(running.map((r) => r.done)), new Promise((done) => { timer = setTimeout(done, mostMs); })]);
    clearTimeout(timer);
  }
}

const NOTHING_TO_COMPARE_ON = "This model cannot run the comparison.";

type Event<T extends EngineEvent["ev"]> = Extract<EngineEvent, { ev: T }>;
export const notice = (msg: string): EngineEvent => (msg.startsWith("Error:") ? { ev: "error", msg: msg.replace(/^Error:\s*/, "") } : { ev: "notice", msg });

const marks = (r: Review, id: string, runs: number): { compare: true; comparing?: true; cost?: string } => ({ compare: true, ...(r.running?.comparing(id) ? { comparing: true as const } : {}), ...(r.estimates && runs ? { cost: compareCost(runs) } : {}) });
const LESSON_RUNS = compareRuns({ kind: "lesson", before: {}, after: {} });

export function memoryPending(r: Review): Event<"memory.pending"> {
  const lessons = new Set(r.compare ? pendingNotes(r.memory).filter((p) => p.kind === "lesson").map((p) => p.id) : []);
  const listed = pendingEvent(r.memory).items, ids = new Set(listed.map((i) => i.id));
  const own = [...listed.map((item) => (lessons.has(item.id) ? { ...item, ...marks(r, item.id, LESSON_RUNS) } : item)), ...(r.running?.shown(r.lane) ?? []).filter((i) => !ids.has(i.id)).map((item) => ({ ...item, ...marks(r, item.id, LESSON_RUNS) }))];
  const items = r.teamNotes ? [...own.filter((n) => n.scope !== "team"), ...r.teamNotes()] : own;
  return { ev: "memory.pending", count: items.length, items };
}

export const answerMemory = (r: Review, said: string): EngineEvent[] => [notice(said), memoryPending(r)];

const state = (c: { applied: boolean; outcome?: string }): "applied" | "waiting" | "rejected" | "undone" => (c.outcome === "rejected" ? "rejected" : c.outcome === "rolled-back" ? "undone" : c.applied ? "applied" : "waiting");

type Project = NonNullable<Event<"skill.review">["project"]>;

function folderOf(r: Review): { item?: { id: string; kind: "trust"; name: string; summary: string }; project?: Project } {
  if (r.chat) return {};
  const items = r.trust.itemsOf(r.cwd), id = `${FOLDER_ITEM}${r.trust.folderId(r.cwd)}`, trusted = r.trust.folderTrusted(r.cwd);
  if (!items.length) return {};
  const summary = basename(r.cwd), key = createHash("sha256").update(items.join("\n")).digest("hex").slice(0, HELD_KEY_LENGTH);
  const project: Project = { id, trusted, summary, key };
  return { project, ...(trusted || r.trust.folderRefused(r.cwd) ? {} : { item: { id, kind: "trust" as const, name: PROJECT_ROW, summary } }) };
}

export function skillReview(r: Review): Event<"skill.review"> {
  const changes = r.book.changes(), folder = folderOf(r), projectOn = folder.project?.trusted !== false;
  const waiting = r.book.staged().map((c) => ({ id: c.id, kind: "change" as const, name: c.name, summary: `${c.action} ${c.name}`, ...(r.compare ? marks(r, c.id, compareRuns({ kind: "skill", before: c.before, after: c.after })) : {}) }));
  const trust = !projectOn ? [] : r.trust.waiting(r.skills()).map((s) => ({ id: `trust:${s.name}`, kind: "trust" as const, name: s.name, summary: s.description, ...(s.findings.length ? { findings: s.findings } : {}) }));
  const plugins = !projectOn ? [] : packsWaiting(r.packs?.() ?? [], r.trust).map((p) => ({ id: `trust:plugin:${p.name}`, kind: "trust" as const, name: p.name, summary: p.description, findings: [...(p.runs.length ? p.runs.flatMap((x) => [`${x.what}: ${x.command} (${x.source})`, ...(x.findings ?? []).map((f) => `  ${f}`)]) : ["It runs no commands."]), ...p.findings] }));
  return { ev: "skill.review", items: [...(folder.item ? [folder.item] : []), ...waiting, ...trust, ...plugins], history: changes.slice(-30).map((c) => ({ id: c.id, name: c.name, action: c.action, actor: c.actor, at: c.at, state: state(c) })), ...(folder.project ? { project: folder.project } : {}) };
}

export function answerSkill(r: Review, id: string, accept: boolean): EngineEvent[] {
  if (id.startsWith(FOLDER_ITEM)) {
    if (id === `${FOLDER_ITEM}${r.trust.folderId(r.cwd)}`) r.trust.trustFolder(r.cwd, accept);
    return [skillReview(r)];
  }
  if (id.startsWith("trust:plugin:")) {
    const pack = r.packs?.().find((p) => p.name === id.slice(13) && p.source === "project" && !p.problem);
    if (!pack) return [{ ev: "error", msg: "That plugin is not here any more." }, skillReview(r)];
    r.trust.answer(packTrustKey(pack), accept);
    return [skillReview(r)];
  }
  if (id.startsWith("trust:")) {
    const skill = r.skills().find((s) => s.name === id.slice(6));
    if (!skill) return [{ ev: "error", msg: "That skill is not here any more." }, skillReview(r)];
    r.trust.answer(skill, accept);
    return [skillReview(r)];
  }
  return [notice(r.book.resolve(id, accept)), skillReview(r)];
}

async function comparedOnce(r: Review, id: string, work: (signal: AbortSignal) => Promise<string>, item?: MemoryPendingItem): Promise<EngineEvent[]> {
  const running = (r.running ?? new Comparisons()).run(id, work, { ...(r.lane !== undefined ? { lane: r.lane } : {}), ...(item ? { item } : {}) });
  return running ? [notice(await running)] : [];
}

export async function compareMemory(r: Review, id: string): Promise<EngineEvent[]> {
  if (!r.compare) return [{ ev: "error", msg: NOTHING_TO_COMPARE_ON }, memoryPending(r)];
  const compare = r.compare;
  const item = pendingEvent(r.memory).items.find((i) => i.id === id);
  return [...(await comparedOnce(r, id, (signal) => comparePending(r.memory, id, new Date().toISOString().slice(0, 10), compare, signal), item)), memoryPending(r)];
}

export async function compareSkillChange(r: Review, id: string): Promise<EngineEvent[]> {
  const change = r.book.staged().find((c) => c.id === id);
  if (!r.compare || !change) return [{ ev: "error", msg: r.compare ? "That change is not waiting any more." : NOTHING_TO_COMPARE_ON }, skillReview(r)];
  const compare = r.compare;
  return [...(await comparedOnce(r, id, (signal) => compareSkill(r.book, change.name, `Staged change ${id}.`, false, compare, signal))), skillReview(r)];
}

export const stopComparing = (r: Review, id: string): EngineEvent[] => (r.running?.stop(id) ? [notice("Stopping the comparison.")] : []);
export const stopMemoryComparing = (r: Review, id: string): EngineEvent[] => [...stopComparing(r, id), memoryPending(r)];
export const stopSkillComparing = (r: Review, id: string): EngineEvent[] => [...stopComparing(r, id), skillReview(r)];

export const rollbackSkill = (r: Review, id?: string): EngineEvent[] => [notice(r.book.rollback(id)), skillReview(r)];

