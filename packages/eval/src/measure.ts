import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { LESSON_FILE, type Score } from "../../engine/src/change-compare.ts";
import { PASSED_AS, noteItems, pendingNotes, resolvePending, type MemoryPaths, type Pending } from "../../engine/src/memory.ts";
import { memoryPathsFor } from "../../cli/src/memory-ui.ts";
import { recordText } from "../../engine/src/memory-records.ts";
import { checkStart } from "../../engine/src/declared-checks.ts";
import { MODEL_USAGE, openBench, sourceOf, type RunSetup } from "./bench.ts";
import { scriptedModel } from "./mock.ts";
import { appendNote, compareRevision, installRevision } from "./revision.ts";
import type { TaskResult } from "./run.ts";
import { loadTasks, type Task } from "./task.ts";
import { LESSONS, TASKS, option } from "./world.ts";

export const MEMORY_TASKS = ["memory-earlier-port", "memory-earlier-typos", "memory-earlier-indonesian", "memory-earlier-vague"];
export const TEAM_TASKS = ["team-three-logs"];
export const TEAM_ASK = " Give each part to its own helper, all of them at the same time.";
export const LEARN_PAIRS: readonly { teach: string; later: string }[] = [{ teach: "learn-build-target", later: "later-build-target" }];
export const MEMORY_ARMS = {
  with: { memory: true, recall: false, fromEarlier: "memory" },
  without: { memory: false, recall: false, fromEarlier: "nothing" },
} as const satisfies Record<string, Pick<RunSetup, "memory" | "recall" | "fromEarlier">>;
const LEARNED_LESSON = "learned";
const SMALL_WINDOW_DEFAULT = 16_000;
const LARGE_WINDOW_DEFAULT = 100_000;

const USAGE = `navvied-eval measure — what memory, lessons and a team are worth

  navvied-eval measure --small <model> --large <model> [--small-upstream <address>] [--large-upstream <address>]
        [--small-window ${SMALL_WINDOW_DEFAULT}] [--large-window ${LARGE_WINDOW_DEFAULT}] [--tasks a,b] [--team-tasks a,b] [--lessons <folder>] [--repeat n] [--out runs.jsonl]
        ${MODEL_USAGE}
  memory: each task with memory on and off, on both models; the asked conversation starts in the project as it was before the earlier
        ones, keeping only memory (on) or nothing (off).
  lessons used: each <task>.md of the folder, the task without and with it, on the small model (the answer is only in the lesson).
  lessons learned: each teaching task on the large model (a small one is not offered Remember), then its later task without and
        with the lessons the agent itself saved from a check that passed in that run.
  team: each team task by helpers at once and by one agent, on the large model (use --at-once 3 so the helpers can run side by side).
`;

export interface Lesson { task: string; text: string }
export const lessonsIn = (folder: string): Lesson[] =>
  (existsSync(folder) ? readdirSync(folder).sort() : []).filter((f) => f.endsWith(".md")).map((f) => ({ task: basename(f, ".md"), text: readFileSync(join(folder, f), "utf8") }));

export interface Timed extends Score { ms: number }
export interface Learned { teach: string; later: string; saved: number; runs: number; unproven: number; without: Score; with: Score }
export interface Measured {
  memory: { size: "small" | "large"; model: string; with: Score; without: Score }[];
  used: { task: string; raised: boolean; before: Score; after: Score }[];
  learned: Learned[];
  team: { task: string; team: Timed; single: Timed }[];
}

const oneLineTitle = (text: string): string => text.split("\n")[0]!.trim();
const LEARNED_SCOPES = ["project", "local", "user", "computer"] as const;
export interface LearnedLesson { scope: (typeof LEARNED_SCOPES)[number]; text: string }
const placesOf = (dir: string, personal: string): MemoryPaths => memoryPathsFor(dir, personal);
const provenBy = (declared: readonly string[]) => (kind: string | undefined, evidence: string | undefined): boolean => kind === "lesson" && declared.some((command) => evidence === `${PASSED_AS}${command}`);
const lessonRecord = (text: string, evidence: string, at: number): string => recordText({ id: `${LEARNED_LESSON}${at}`, title: oneLineTitle(text), body: text, kind: "lesson", tags: [], status: "active", evidence });

export interface Proposal { action: Pending["action"]; scope: Pending["scope"]; text: string; kind?: string; evidence?: string; reason?: string; accepted: boolean }

export function acceptProvenProposals(dir: string, personal: string, declared: readonly string[]): Proposal[] {
  const paths = placesOf(dir, personal), proven = provenBy(declared), today = new Date().toISOString().slice(0, 10);
  return pendingNotes(paths).map((p) => {
    const accepted = p.action === "add" && proven(p.kind, p.evidence);
    if (accepted) resolvePending(paths, p.id, true, today);
    return { action: p.action, scope: p.scope, text: p.text, ...(p.kind ? { kind: p.kind } : {}), ...(p.evidence ? { evidence: p.evidence } : {}), ...(p.reason ? { reason: p.reason } : {}), accepted };
  });
}

export function provenLessons(dir: string, personal: string, declared: readonly string[]): LearnedLesson[] {
  const paths = placesOf(dir, personal), proven = provenBy(declared);
  return LEARNED_SCOPES.flatMap((scope) => noteItems(paths, scope).filter((n) => proven(n.kind, n.evidence)).map((n, at) => ({ scope, text: lessonRecord(n.body, n.evidence!, at) })));
}

export function carryLessons(lessons: readonly LearnedLesson[], dir: string, personal: string): void {
  const paths = placesOf(dir, personal);
  for (const l of lessons) appendNote(paths[l.scope]!, l.text);
}

const solved = (s: Score): string => `${s.solved}/${s.total}`;
const timed = (t: Timed): string => `${(t.ms / 1000).toFixed(1)}s, ${solved(t)}`;

export function measureTable(m: Measured): string {
  const raised = m.used.filter((l) => l.raised);
  return [
    "| model | solved with memory | solved without |", "|---|---|---|",
    ...m.memory.map((r) => `| ${r.size} (${r.model}) | ${solved(r.with)} | ${solved(r.without)} |`),
    "",
    `Hand-written lessons the agent used (the answer is only in the lesson): ${raised.length} of ${m.used.length}${raised.length ? ` (${raised.map((l) => l.task).join(", ")})` : ""}.`,
    "",
    "| teaching task | later task | runs that saved a proven lesson | proposals not accepted | later task without them | with them |", "|---|---|---|---|---|---|",
    ...m.learned.map((r) => `| ${r.teach} | ${r.later} | ${r.saved}/${r.runs} | ${r.unproven} | ${solved(r.without)} | ${solved(r.with)} |`),
    "",
    "| task | team: wall time, solved | one agent: wall time, solved |", "|---|---|---|",
    ...m.team.map((r) => `| ${r.task} | ${timed(r.team)} | ${timed(r.single)} |`),
  ].join("\n");
}

const tally = (results: readonly TaskResult[]): Timed => {
  const counted = results.filter((r) => r.reason !== "skipped");
  return { solved: counted.filter((r) => r.passed).length, total: counted.length, ms: counted.reduce((n, r) => n + r.ms - (r.waitedMs ?? 0), 0) / (counted.length || 1) };
};
const score = ({ solved: s, total }: Timed): Score => ({ solved: s, total });

export async function measureCommand(args: string[]): Promise<number> {
  const one = (name: string): string | undefined => option(args, name)[0];
  const small = one("small"), large = one("large");
  if (!small || !large) { process.stderr.write(USAGE); return 2; }
  const source = sourceOf(args);
  if (typeof source === "string") { process.stderr.write(`${source}\n`); return 2; }
  const list = (name: string, otherwise: readonly string[]): string[] => { const got = option(args, name).flatMap((s) => s.split(",")).filter(Boolean); return got.length ? got : [...otherwise]; };
  const out = one("out");
  const repeat = Math.max(1, Number(one("repeat")) || 1);
  const sizes = (["small", "large"] as const).map((size) => {
    const upstream = one(`${size}-upstream`);
    return { size, model: size === "small" ? small : large, window: Number(one(`${size}-window`)) || (size === "small" ? SMALL_WINDOW_DEFAULT : LARGE_WINDOW_DEFAULT), ...(upstream ? { upstream } : {}) };
  });
  const [smallRun, largeRun] = sizes.map(({ size: _size, ...setup }): RunSetup => setup) as [RunSetup, RunSetup];
  let bench;
  try {
    const lessons = lessonsIn(one("lessons") ?? LESSONS);
    const memoryTasks = loadTasks(TASKS, list("tasks", MEMORY_TASKS));
    const pairs = LEARN_PAIRS.map((p) => ({ teach: loadTasks(TASKS, [p.teach])[0]!, later: loadTasks(TASKS, [p.later])[0]! }));
    const teamTasks = loadTasks(TASKS, list("team-tasks", TEAM_TASKS));
    bench = openBench(source, scriptedModel(source));
    if (out) writeFileSync(out, "");
    const run = async (arm: string, task: Task, setup: RunSetup, more: () => Record<string, unknown> = () => ({})): Promise<TaskResult> => {
      const result = await bench!.run(task, { ...setup, commands: true });
      if (result.modelErrors && !result.passed) throw new Error(`the model failed during ${task.id} (${arm}), so nothing more is measured`);
      if (out) appendFileSync(out, `${JSON.stringify({ ...result, ...more(), arm })}\n`);
      process.stderr.write(`${result.passed ? "pass" : "FAIL"}  ${task.id}  ${arm}  ${(result.ms / 1000).toFixed(1)}s${result.passed ? "" : `  (${result.reason})`}\n`);
      return result;
    };
    const repeated = async (arm: string, task: Task, setup: RunSetup): Promise<TaskResult[]> => {
      const results: TaskResult[] = [];
      for (let i = 0; i < repeat; i++) results.push(await run(arm, task, setup));
      return results;
    };
    const measured: Measured = { memory: [], used: [], learned: [], team: [] };
    for (const [i, { size, model }] of sizes.entries()) {
      const setup = i ? largeRun : smallRun;
      const on: TaskResult[] = [], off: TaskResult[] = [];
      for (const task of memoryTasks) {
        on.push(...await repeated(`${size}:memory`, task, { ...setup, ...MEMORY_ARMS.with }));
        off.push(...await repeated(`${size}:no-memory`, task, { ...setup, ...MEMORY_ARMS.without }));
      }
      measured.memory.push({ size, model, with: score(tally(on)), without: score(tally(off)) });
    }
    for (const lesson of lessons) {
      const task = loadTasks(TASKS, [lesson.task]);
      const verdict = await compareRevision({ kind: "lesson", name: lesson.task, before: {}, after: { [LESSON_FILE]: lesson.text } }, task, repeat, (t, files, side) =>
        run(`lesson:${side === "new" ? "with" : "without"}`, t, { ...smallRun, seed: (dir) => installRevision(dir, "lesson", lesson.task, files) }));
      measured.used.push({ task: lesson.task, raised: verdict.after.solved > verdict.before.solved, before: verdict.before, after: verdict.after });
    }
    for (const { teach, later } of pairs) {
      const without: TaskResult[] = [], withLessons: TaskResult[] = [], declared = checkStart(join(teach.dir, "repo")).commands;
      let saved = 0, unproven = 0;
      for (let i = 0; i < repeat; i++) {
        let lessons: LearnedLesson[] = [], proposals: Proposal[] = [];
        const taught = await run("learn:teach", teach, { ...largeRun, recordSaved: true, collect: (dir, personal) => {
          proposals = acceptProvenProposals(dir, personal, declared);
          lessons = provenLessons(dir, personal, declared);
        } }, () => ({ proposals }));
        const left = proposals.filter((p) => !p.accepted);
        unproven += left.length;
        process.stderr.write(`learn  ${teach.id}  run ${i + 1} was told to save a lesson ${taught.nudges?.length ? `after ${taught.nudges.map((n) => `${n.command} (${n.after})`).join(", ")}` : "never"}\n`);
        for (const p of left) process.stderr.write(`learn  ${teach.id}  run ${i + 1} proposal not accepted (${p.action}, kind ${p.kind ?? "note"}, evidence ${p.evidence ?? "none"}): ${p.text}\n`);
        if (!lessons.length) { process.stderr.write(`learn  ${teach.id}  run ${i + 1} saved no proven lesson, so ${later.id} is not run for it\n`); continue; }
        saved += 1;
        without.push(await run("learn:without", later, largeRun));
        withLessons.push(await run("learn:with", later, { ...largeRun, seed: (dir, personal) => carryLessons(lessons, dir, personal) }));
      }
      measured.learned.push({ teach: teach.id, later: later.id, saved, runs: repeat, unproven, without: score(tally(without)), with: score(tally(withLessons)) });
    }
    for (const task of teamTasks) {
      const team = await repeated("team", { ...task, prompt: `${task.prompt}${TEAM_ASK}` }, largeRun);
      const single = await repeated("single", task, { ...largeRun, helpers: false });
      measured.team.push({ task: task.id, team: tally(team), single: tally(single) });
    }
    process.stdout.write(`${measureTable(measured)}\n`);
    return 0;
  } catch (e) {
    process.stderr.write(`error: ${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  } finally { bench?.close(); }
}
