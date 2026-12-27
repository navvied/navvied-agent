import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { tokensOfChars } from "../../engine/src/context.ts";
import { memoryText, readyMemory, type MemoryPaths } from "../../engine/src/memory.ts";
import { recordText, type MemoryRecord } from "../../engine/src/memory-records.ts";
import { openBench } from "./bench.ts";
import { scriptedModel } from "./mock.ts";
import { loadTasks } from "./task.ts";
import { CLI, TASKS, option } from "./world.ts";

export const SMALL_PROMPT_BUDGET = 4_400;
export const FILLED_SMALL_PROMPT_BUDGET = 5_600;
export const NOTES_DEFAULT = 2_000;
export const NOTES_MOST = 10_000;
export const READING_TARGET_MS = 20;
export const READING_MARGIN = 3;
const TURNS_DEFAULT = 100;
const RUNS_DEFAULT = 3;
const WINDOWS = { small: 16_000, large: 100_000 } as const;
const TASK = "fix-off-by-one";
const PLACES = ["user", "computer", "project", "local"] as const;
const SUBJECTS = ["test", "range", "release", "deploy", "review", "format", "database", "server", "branch", "label"];
const STANDING_EVERY = 10;

const noteOf = (place: string, i: number): MemoryRecord => {
  const subject = SUBJECTS[i % SUBJECTS.length]!;
  const body = `Fix the ${subject} function number ${i} of the ${place} notes and run the tests before saying it is done.`;
  return { id: `${place.slice(0, 2)}${i.toString(36).padStart(4, "0")}`, title: body, body, kind: i % STANDING_EVERY ? "note" : "instruction", tags: [], status: "active" };
};

const notesText = (place: string, count: number): string => `# What navvied remembers\n\n${Array.from({ length: count }, (_, i) => recordText(noteOf(place, i))).join("")}`;

function fill(paths: Record<(typeof PLACES)[number], string>, total: number): void {
  for (const place of PLACES) {
    mkdirSync(dirname(paths[place]), { recursive: true });
    writeFileSync(paths[place], notesText(place, Math.ceil(total / PLACES.length)));
  }
}

const pathsIn = (project: string, config: string): Record<(typeof PLACES)[number], string> => ({
  user: join(config, "memory.md"), computer: join(config, "computer-memory.md"), project: join(project, ".navvied", "memory.md"), local: join(project, ".navvied", "local", "memory.md"),
});

export interface Weight { size: keyof typeof WINDOWS; memory: "empty" | "full"; chars: number; tools: number; tokens: number }

export async function promptWeights(notes = NOTES_DEFAULT, command: string[] = [process.execPath, CLI]): Promise<Weight[]> {
  const [task] = loadTasks(TASKS, [TASK]);
  const bench = openBench({ command, atOnce: 1 }, scriptedModel({ mock: "lazy" }));
  try {
    const out: Weight[] = [];
    for (const size of ["small", "large"] as const) {
      for (const memory of ["empty", "full"] as const) {
        const result = await bench.run(task!, { model: size, window: WINDOWS[size], ...(memory === "full" ? { seed: (dir: string, config: string) => fill(pathsIn(dir, config), notes) } : {}) });
        if (!result.prompt) throw new Error(`no request was seen for the ${size} model: ${result.error ?? result.reason}`);
        const chars = result.prompt.systemChars + result.prompt.contextChars + result.prompt.toolChars;
        out.push({ size, memory, chars, tools: result.prompt.tools, tokens: tokensOfChars(chars) });
      }
    }
    return out;
  } finally { bench.close(); }
}

export const percentile = (times: readonly number[], p: number): number => [...times].sort((a, b) => a - b)[Math.max(0, Math.ceil((p / 100) * times.length) - 1)] ?? 0;

export interface Retrieval { size: keyof typeof WINDOWS; notes: number; turns: number; first: number; ready: number; p50: number; p95: number; changed: number; readings: number[] }

const filled = (root: string, name: string, notes: number): Record<(typeof PLACES)[number], string> => {
  const files = pathsIn(join(root, name, "project"), join(root, name, "config"));
  fill(files, notes);
  return files;
};

const readingTime = (paths: MemoryPaths, small: boolean, i: number): number => {
  const started = performance.now();
  memoryText(paths, `please fix the ${SUBJECTS[i % SUBJECTS.length]} function number ${i}`, undefined, small);
  return performance.now() - started;
};

export async function retrievalTimes(notes = NOTES_DEFAULT, turns = TURNS_DEFAULT, small = true): Promise<Retrieval> {
  const root = mkdtempSync(join(tmpdir(), "navvied-eval-weigh-"));
  try {
    const cold = filled(root, "cold", notes), started = filled(root, "started", notes);
    const first = readingTime(cold, small, 0);
    await readyMemory(started);
    const [ready = 0, ...again] = Array.from({ length: turns }, (_, i) => readingTime(started, small, i));
    appendFileSync(started.project, recordText(noteOf("kept", turns)));
    return { size: small ? "small" : "large", notes, turns, first, ready, p50: percentile(again, 50), p95: percentile(again, 95), changed: readingTime(started, small, turns), readings: again };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export interface ReadingVerdict { ready: number; changed: number; p95: number; p50: number; within: boolean }

export function readingVerdict(runs: readonly Retrieval[]): ReadingVerdict {
  const every = runs.flatMap((t) => t.readings), ready = Math.max(...runs.map((t) => t.ready)), changed = Math.max(...runs.map((t) => t.changed));
  const p95 = percentile(every, 95), p50 = percentile(every, 50);
  return { ready, changed, p95, p50, within: ready < READING_TARGET_MS && changed < READING_TARGET_MS && p95 < READING_TARGET_MS && p50 * READING_MARGIN < READING_TARGET_MS };
}

const verdictRow = (size: string, v: ReadingVerdict): string => `| ${size} | ${v.ready.toFixed(1)} ms | ${v.changed.toFixed(1)} ms | ${v.p95.toFixed(1)} ms | ${v.p50.toFixed(1)} ms | ${v.within ? "yes" : "NO"} |`;

export async function weighCommand(args: string[]): Promise<number> {
  const number = (name: string, otherwise: number): number => Number(option(args, name)[0]) || otherwise;
  const notes = number("notes", NOTES_MOST), turns = number("turns", TURNS_DEFAULT), runs = number("runs", RUNS_DEFAULT);
  const weights = await promptWeights(notes, option(args, "cli")[0]?.split(/\s+/));
  const measured: Retrieval[][] = [];
  for (const small of [true, false]) { const each: Retrieval[] = []; for (let i = 0; i < runs; i++) each.push(await retrievalTimes(notes, turns, small)); measured.push(each); }
  const verdicts = measured.map(readingVerdict);
  process.stdout.write(`${[
    "| model | memory | prompt and tool characters | tokens | tools |", "|---|---|---|---|---|",
    ...weights.map((w) => `| ${w.size} | ${w.memory === "full" ? `${notes} notes` : "empty"} | ${w.chars} | ${w.tokens} | ${w.tools} |`),
    "",
    "| model | notes | turns | first reading before the notes are ready | first reading after they are ready | reading p50 | reading p95 | reading after one note was kept |", "|---|---|---|---|---|---|---|---|",
    ...measured.flat().map((t) => `| ${t.size} | ${t.notes} | ${t.turns} | ${t.first.toFixed(1)} ms | ${t.ready.toFixed(1)} ms | ${t.p50.toFixed(1)} ms | ${t.p95.toFixed(1)} ms | ${t.changed.toFixed(1)} ms |`),
    "",
    `| model, ${runs} runs | slowest first reading after ready | slowest reading after a note was kept | reading p95 | reading p50 (x${READING_MARGIN}) | within ${READING_TARGET_MS} ms |`, "|---|---|---|---|---|---|",
    verdictRow("small", verdicts[0]!), verdictRow("large", verdicts[1]!),
  ].join("\n")}\n`);
  return verdicts.every((v) => v.within) ? 0 : 1;
}
