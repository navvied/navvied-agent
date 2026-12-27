import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { LESSON_FILE, type Comparison, type Revision, type Score } from "../../engine/src/change-compare.ts";
import { writeAtomically } from "../../engine/src/state-file.ts";
import type { Bench } from "./bench.ts";
import type { TaskResult } from "./run.ts";
import { filesOf, type Task } from "./task.ts";

const NOTES = join(".navvied", "memory.md");

export function installRevision(dir: string, kind: Revision["kind"], name: string, files: Record<string, string>): void {
  if (kind === "skill") {
    const root = join(dir, ".navvied", "skills", name);
    rmSync(root, { recursive: true, force: true });
    for (const [file, text] of Object.entries(files)) writeAtomically(join(root, file), text, { mode: "kept", durable: false });
    return;
  }
  const lesson = files[LESSON_FILE];
  if (lesson) appendNote(join(dir, NOTES), lesson);
}

export function appendNote(file: string, text: string): void {
  const have = existsSync(file) ? readFileSync(file, "utf8").trimEnd() : "";
  writeAtomically(file, `${have ? `${have}\n\n` : ""}${text}`, { mode: "kept", durable: false });
}

interface Tally { solved: number; total: number; steps: number; tokens: number }
const perRun = (n: number, t: Tally): number => n / (t.total || 1);
const rounded = (t: Tally): Score => ({ solved: t.solved, total: t.total, steps: Number(perRun(t.steps, t).toFixed(2)), tokens: Math.round(perRun(t.tokens, t)) });
const said = (s: Score): string => `${s.solved} of ${s.total} runs (${s.steps!.toFixed(1)} steps, ${s.tokens!.toLocaleString("en-US")} tokens a run)`;

export const COST_MARGIN = 0.1;
const beyond = (fresh: number, old: number): number => (Math.abs(fresh - old) > old * COST_MARGIN ? Math.sign(old - fresh) : 0);

export function newIsBetter(after: Score, before: Score): boolean {
  const rate = (s: Score): number => s.solved / (s.total || 1);
  if (rate(after) !== rate(before)) return rate(after) > rate(before);
  const steps = beyond(after.steps ?? 0, before.steps ?? 0);
  return steps ? steps > 0 : beyond(after.tokens ?? 0, before.tokens ?? 0) > 0;
}

export async function compareRevision(revision: Revision, tasks: readonly Task[], repeat: number, run: (task: Task, files: Record<string, string>, side: "old" | "new") => Promise<TaskResult>): Promise<Comparison> {
  if (!tasks.length) throw new Error("no task exercises this change, so nothing was compared");
  const old: Tally = { solved: 0, total: 0, steps: 0, tokens: 0 }, fresh: Tally = { solved: 0, total: 0, steps: 0, tokens: 0 };
  for (let i = 0; i < repeat; i++) {
    for (const task of tasks) {
      for (const [side, files, tally] of [["old", revision.before, old], ["new", revision.after, fresh]] as const) {
        const result = await run(task, files, side);
        if (result.reason === "skipped") continue;
        if (result.modelErrors && !result.passed) throw new Error(`the model failed during ${task.id}, so nothing was compared`);
        tally.total += 1;
        tally.steps += result.toolCalls;
        tally.tokens += (result.inTokens ?? 0) + result.outTokens;
        if (result.passed) tally.solved += 1;
      }
    }
  }
  if (!old.total || !fresh.total) throw new Error("no run could be counted, so nothing was compared");
  if (!old.solved && !fresh.solved) throw new Error("the model solved no task with either version, so nothing was compared");
  const before = rounded(old), after = rounded(fresh);
  return { keep: newIsBetter(after, before) ? "new" : "old", why: `the new version solves ${said(after)}, the old one ${said(before)}`, before, after, repeats: repeat, tasks: tasks.map((t) => t.id) };
}

export function versionAt(path: string | undefined, kind: Revision["kind"]): Record<string, string> {
  if (!path || !existsSync(path)) return {};
  if (statSync(path).isDirectory()) return filesOf(path);
  return { [kind === "lesson" ? LESSON_FILE : "SKILL.md"]: readFileSync(path, "utf8") };
}

export const trusting = (task: Task, kind: Revision["kind"]): Task => (kind === "skill" ? { ...task, trust: true } : task);

export function compareOn(bench: Bench, revision: Revision, tasks: readonly Task[], brain: { model: string; window: number }, repeat: number, said: (line: string) => void = () => {}): Promise<Comparison> {
  return compareRevision(revision, tasks, repeat, async (task, files, side) => {
    const result = await bench.run(trusting(task, revision.kind), { ...brain, seed: (dir: string) => installRevision(dir, revision.kind, revision.name, files) });
    said(`${result.passed ? "pass" : "FAIL"}  ${task.id}  ${side}${result.passed ? "" : `  (${result.reason})`}`);
    return result;
  });
}
