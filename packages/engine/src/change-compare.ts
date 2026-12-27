import type { Change, SkillBook } from "./skill-book.ts";
import { draftLesson, keepComparison, keepRecord, projectRoot, takePending, type Kept, type MemoryOp, type MemoryPaths, type MemoryWho } from "./memory.ts";

export interface Revision { kind: "skill" | "lesson"; name: string; before: Record<string, string>; after: Record<string, string>; project?: string }
export interface Score { solved: number; total: number; steps?: number; tokens?: number }
export interface Comparison { keep: "new" | "old"; why: string; before: Score; after: Score; repeats?: number; tasks?: string[] }
export type CompareChange = (revision: Revision, signal: AbortSignal) => Promise<Comparison>;

export const LESSON_FILE = "lesson.md";
export const EXAMPLES_FILE = "examples.json";
export const MOST_EXAMPLES = 5;
export const COMPARE_REPEATS = 3;
export const COMPARE_VERSIONS = 2;
export const COMPARE_TOKENS_PER_RUN = 40_000;
export const COMPARE_MOST_TOKENS = 1_500_000;
export const COMPARE_RUN_MOST_MS = 6 * 60_000;
const waitingFor = (why: string): string => `Waiting for the person (${why}).`;
export const COMPARE_WAITS = {
  none: waitingFor("no comparison model"),
  program: waitingFor("model runs in another program"),
  off: waitingFor("comparing off"),
  nested: waitingFor("inside a comparison run"),
  untested: waitingFor("nothing to compare on"),
  custom: waitingFor("may cost money: custom command"),
} as const;
export type CompareHold = { asks: true; custom?: true } | { reason: string };

const examplesIn = (text: string | undefined): number => {
  try { const list = JSON.parse(text ?? "") as unknown; return Array.isArray(list) ? Math.min(list.length, MOST_EXAMPLES) : 0; } catch { return 0; }
};
export const compareTasks = (r: Pick<Revision, "kind" | "before" | "after">): number => (r.kind === "lesson" ? 1 : examplesIn(r.before[EXAMPLES_FILE] ?? r.after[EXAMPLES_FILE]));
export const compareRuns = (r: Pick<Revision, "kind" | "before" | "after">): number => compareTasks(r) * COMPARE_REPEATS * COMPARE_VERSIONS;
export const compareTokens = (runs: number): number => Math.min(runs * COMPARE_TOKENS_PER_RUN, COMPARE_MOST_TOKENS);
export const compareBudgetMs = (r: Pick<Revision, "kind" | "before" | "after">): number => Math.max(1, compareRuns(r)) * COMPARE_RUN_MOST_MS;
export const compareCost = (runs: number): string => `${runs} runs, about ${compareTokens(runs).toLocaleString("en-US")} tokens, never more than ${COMPARE_MOST_TOKENS.toLocaleString("en-US")}`;
export const compareAsks = (runs: number): string => waitingFor(`may cost money: ${compareCost(runs)}`);

export function heldFromComparing(compare: CompareChange | undefined, hold: CompareHold | undefined, revision: Pick<Revision, "kind" | "before" | "after">): string | undefined {
  if (hold && "reason" in hold) return hold.reason;
  if (!compare) return COMPARE_WAITS.none;
  if (!hold) return undefined;
  if (hold.custom) return COMPARE_WAITS.custom;
  const runs = compareRuns(revision);
  return runs ? compareAsks(runs) : COMPARE_WAITS.untested;
}

export async function comparePending(paths: MemoryPaths, id: string, today: string, compare: CompareChange, signal: AbortSignal): Promise<string> {
  const taken = takePending(paths, id);
  if (typeof taken === "string") return taken;
  return (await compareLesson(taken.paths, taken.op, { today, origin: taken.origin, approved: true }, compare, signal)).said;
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const unproven = (error: unknown): string => `The comparison could not run (${reasonOf(error)}), so the change stays proposed.`;
const numbers = (j: Comparison): string => `${j.why} (new ${j.after.solved}/${j.after.total}, old ${j.before.solved}/${j.before.total})`;

export async function compareSkill(book: SkillBook, name: string, said: string, held: boolean, compare: CompareChange, signal: AbortSignal): Promise<string> {
  const change: Change | undefined = book.staged().filter((c) => c.name === name).at(-1);
  if (!change) return said;
  let comparison: Comparison;
  try { comparison = await compare({ kind: "skill", name, before: change.before, after: change.after }, signal); } catch (error) { return `${said} ${unproven(error)}`; }
  book.compared(change.id, comparison);
  if (comparison.keep === "old") { book.resolve(change.id, false); return `Not applied: ${numbers(comparison)}.`; }
  if (held) return `${said} Compared: ${numbers(comparison)}.`;
  return `${book.resolve(change.id, true)} Compared: ${numbers(comparison)}.`;
}

export async function compareLesson(paths: MemoryPaths, op: MemoryOp, who: MemoryWho, compare: CompareChange, signal: AbortSignal): Promise<Kept> {
  const draft = who.stage ? undefined : draftLesson(paths, op, who);
  if (!draft) return keepRecord(paths, op, who);
  let comparison: Comparison;
  try {
    comparison = await compare({ kind: "lesson", name: draft.name, before: draft.before ? { [LESSON_FILE]: draft.before } : {}, after: { [LESSON_FILE]: draft.after }, project: projectRoot(paths) }, signal);
  } catch (error) { return { said: `${keepRecord(paths, op, { ...who, stage: true }).said} ${unproven(error)}` }; }
  keepComparison(paths, op.scope, draft.name, comparison, who.today);
  if (comparison.keep === "old") return { said: `Not applied: ${numbers(comparison)}.` };
  const kept = keepRecord(paths, op, who);
  return { ...kept, said: `${kept.said} Compared: ${numbers(comparison)}.` };
}
