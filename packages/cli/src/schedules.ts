import { isFlag, isNumber, isText, listOf, lockedChange, oneOf, optional, readState, shaped, writeAtomically, type OriginBook } from "@navvied/engine";
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import type { PromptWriter, ScheduleRunInfo, ScheduleWhen, ScheduleOff } from "@navvied/protocol";
import { SHORTEST_REPEAT_MS, isTimeZone } from "@navvied/engine";
import { dueSince, nextRun, parseCron } from "./cron.ts";

export interface RunRecord { at: number; due?: number; code?: number | null; file?: string; cancelled?: true; said?: string; unknown?: true }

const MOST_RUNS = 20;
export const LATE_MS = 120_000;

export interface Job {
  id: string;
  cron: string;
  every?: number;
  start?: number;
  at?: number;
  tz?: string;
  from?: number;
  runs?: RunRecord[];
  prompt: string;
  cwd: string;
  mode: "plan" | "auto";
  created: number;
  lastRun?: number;
  title?: string;
  disabled?: boolean;
  off?: ScheduleOff;
  origins?: readonly string[];
  person?: true;
  kind?: "agent" | "chat";
  lastCode?: number | null;
  missed?: { at: number; reason: "off" };
}

const isCode = (value: unknown): boolean => value === null || isNumber(value);

const isRun = shaped({ at: isNumber, due: optional(isNumber), code: optional(isCode), file: optional(isText), cancelled: optional(isFlag), said: optional(isText), unknown: optional(isFlag) });

const isJob = shaped({ id: isText, cron: isText, every: optional(isNumber), start: optional(isNumber), at: optional(isNumber), tz: optional(isText), from: optional(isNumber), runs: optional(listOf(isRun)), prompt: isText, cwd: isText, mode: oneOf("plan", "auto"), created: isNumber, lastRun: optional(isNumber), title: optional(isText), disabled: optional(isFlag), kind: optional(oneOf("agent", "chat")), person: optional(isFlag), lastCode: optional(isCode), missed: optional(shaped({ at: isNumber, reason: oneOf("off") })) });

const holdsOnlyJobs = shaped({ jobs: listOf(isJob) });

const isOpen = (run: RunRecord): boolean => run.code === undefined;

export class ScheduleStore {
  #told: () => void = () => undefined;

  constructor(private readonly path: string, readonly originBook: OriginBook) {}

  whenSaved(tell: () => void): void {
    this.#told = tell;
  }

  list(): Job[] {
    return this.#saved().map((j) => this.#shown(j));
  }

  #shown(j: Job): Job {
    return this.#withdrawn(j) ? { ...j, disabled: true, off: "device-removed" } : j;
  }

  #withdrawn(j: Job): boolean {
    return !this.originBook.allows(j.origins ?? []);
  }

  #saved(): Job[] {
    return readState<{ jobs: Job[] }>(this.path, holdsOnlyJobs)?.jobs ?? [];
  }

  #change<T>(fn: (jobs: Job[]) => { jobs?: Job[]; result: T }): T {
    const done = lockedChange(this.path, () => {
      const made = fn(this.#saved());
      if (made.jobs) this.#save(made.jobs);
      return made;
    });
    if (done.jobs) this.#told();
    return done.result;
  }

  #save(jobs: Job[]): void {
    writeAtomically(this.path, `${JSON.stringify({ jobs }, null, 2)}\n`);
  }

  add(input: { cron?: string; every?: number; start?: number; at?: number; tz?: string; prompt: string; cwd: string; mode?: "plan" | "auto"; title?: string; kind?: "agent" | "chat" }, now = Date.now(), origins: readonly string[] = [], by: PromptWriter = "model"): Job | string {
    const timing = checkTiming(input);
    if (typeof timing === "string") return timing;
    if (!input.prompt.trim()) return "say what the task is";
    return this.#change<Job | string>((jobs) => {
      const job: Job = { id: randomBytes(3).toString("hex"), prompt: input.prompt.trim(), cwd: input.cwd, mode: input.mode ?? "plan", ...timing, created: now, ...(input.title?.trim() ? { title: input.title.trim().slice(0, 80) } : {}), ...(input.kind === "chat" ? { kind: "chat" as const } : {}), ...(origins.length ? { origins } : {}), ...(by === "person" ? { person: true as const } : {}), lastRun: now };
      return { jobs: [...jobs, job], result: this.#shown(job) };
    });
  }

  remove(id: string): boolean {
    return this.#change<boolean>((jobs) => {
      const rest = jobs.filter((j) => j.id !== id);
      return rest.length === jobs.length ? { result: false } : { jobs: rest, result: true };
    });
  }

  update(id: string, change: { title?: string; cron?: string; every?: number; start?: number; at?: number; tz?: string; prompt?: string; mode?: "plan" | "auto"; cwd?: string; enabled?: boolean }, now = Date.now(), origins: readonly string[] = [], by: PromptWriter = "model"): Job | string {
    return this.#change<Job | string>((jobs) => {
      const had = jobs.find((j) => j.id === id);
      if (!had) return { result: "that task was not found" };
      const retimed = change.cron !== undefined || change.every !== undefined || change.at !== undefined;
      const timing = retimed || change.tz !== undefined ? checkTiming({ cron: retimed ? change.cron : had.cron, every: retimed ? change.every : had.every, start: retimed ? change.start : had.start, at: retimed ? change.at : had.at, tz: change.tz ?? had.tz }) : undefined;
      if (typeof timing === "string") return { result: timing };
      if (change.prompt !== undefined && !change.prompt.trim()) return { result: "say what the task is" };
      const { cron: _c, every: _e, start: _s, at: _a, tz: _z, ...rest } = had;
      const next: Job = {
        ...(timing ? { ...rest, ...timing, ...(retimed ? { from: now } : {}) } : had),
        ...(change.title !== undefined ? { title: change.title.trim().slice(0, 80) } : {}),
        ...(change.prompt !== undefined ? { prompt: change.prompt.trim() } : {}),
        ...(change.mode !== undefined ? { mode: change.mode } : {}),
        ...(change.cwd !== undefined ? { cwd: change.cwd } : {}),
      };
      if (change.prompt !== undefined) { if (by === "person") next.person = true; else delete next.person; }
      if (change.enabled !== undefined) { if (change.enabled) { if (had.disabled || this.#withdrawn(had)) next.from = now; delete next.disabled; } else next.disabled = true; }
      if (origins.length && changesTheRun(change)) next.origins = [...new Set([...(had.origins ?? []), ...origins])];
      else if (!origins.length && change.enabled === true) delete next.origins;
      return { jobs: jobs.map((j) => (j.id === id ? next : j)), result: this.#shown(next) };
    });
  }

  finished(id: string, code: number | null, file?: string, now = Date.now(), cancelled = false, said?: string, started?: number): void {
    const ended = (j: Job): Job => {
      const runs = j.runs ?? [];
      const at = runs.findIndex((run, index) => run.code === undefined && (started === undefined ? index === 0 : run.at === started));
      const done: RunRecord = { ...(runs[at] ?? { at: started ?? now }), code, ...(file ? { file } : {}), ...(cancelled ? { cancelled: true as const } : {}), ...(said ? { said } : {}) };
      return { ...j, lastCode: code, runs: (at < 0 ? [done, ...runs] : runs.with(at, done)).slice(0, MOST_RUNS) };
    };
    this.#change((jobs) => ({ jobs: jobs.map((j) => (j.id === id ? ended(j) : j)), result: undefined }));
  }

  markRun(id: string, at: number, due?: number): boolean {
    return this.#change<boolean>((jobs) => {
      const job = jobs.find((j) => j.id === id);
      if (!job || (due !== undefined && dueAt(job, at) === undefined)) return { result: false };
      const late = due !== undefined && at - due > LATE_MS;
      const { missed: _gone, ...rest } = job;
      const run: RunRecord = { at, ...(late ? { due } : {}) };
      const started: Job = { ...rest, ...(late ? { missed: { at: due, reason: "off" as const } } : {}), lastRun: at, runs: [run, ...(job.runs ?? [])].slice(0, MOST_RUNS) };
      return { jobs: jobs.map((j) => (j.id === id ? started : j)), result: true };
    });
  }

  closeLost(isGoing: (id: string) => boolean): void {
    const lost = (job: Job, run: RunRecord): boolean => isOpen(run) && !isGoing(job.id);
    if (!this.#saved().some((job) => job.runs?.some((run) => lost(job, run)))) return;
    const closed = (job: Job): Job => (job.runs ? { ...job, runs: job.runs.map((run) => (lost(job, run) ? { ...run, code: null, unknown: true as const } : run)) } : job);
    this.#change((jobs) => ({ jobs: jobs.map(closed), result: undefined }));
  }

  get exists(): boolean { return existsSync(this.path); }
}

const WHAT_DECIDES_A_RUN = ["cron", "every", "at", "tz", "prompt", "mode", "cwd"] as const;

const changesTheRun = (change: Partial<Record<(typeof WHAT_DECIDES_A_RUN)[number], unknown>> & { enabled?: boolean }): boolean =>
  change.enabled === true || WHAT_DECIDES_A_RUN.some((field) => change[field] !== undefined);

function checkTiming(t: { cron?: string | undefined; every?: number | undefined; start?: number | undefined; at?: number | undefined; tz?: string | undefined }): { cron: string; every?: number; start?: number; at?: number; tz?: string } | string {
  const given = [t.cron?.trim() ? "cron" : "", t.every !== undefined ? "every" : "", t.at !== undefined ? "at" : ""].filter(Boolean);
  if (given.length !== 1) return "say when with one schedule: a cron of five fields, an interval, or one time";
  if (t.tz && !isTimeZone(t.tz)) return `"${t.tz}" is not a time zone`;
  const zone = t.tz ? { tz: t.tz } : {};
  if (t.every !== undefined) return t.every < SHORTEST_REPEAT_MS ? "a task may repeat at most once every 60 seconds" : { cron: "", every: t.every, ...(t.start !== undefined ? { start: t.start } : {}), ...zone };
  if (t.at !== undefined) return Number.isFinite(t.at) ? { cron: "", at: t.at, ...zone } : "that time is not valid";
  const parsed = parseCron(t.cron!);
  return typeof parsed === "string" ? parsed : { cron: t.cron!.trim(), ...zone };
}

export const fieldsOf = (w: ScheduleWhen): { cron: string } | { every: number; start?: number } | { at: number } => (w.kind === "cron" ? { cron: w.cron } : w.kind === "every" ? { every: w.ms, ...(w.start !== undefined ? { start: w.start } : {}) } : { at: w.at });

export const whenOf = (j: Job): ScheduleWhen => (j.every !== undefined ? { kind: "every", ms: j.every, ...(j.start !== undefined ? { start: j.start } : {}) } : j.at !== undefined ? { kind: "at", at: j.at } : { kind: "cron", cron: j.cron });

export function runInfos(j: Job, limit: number): ScheduleRunInfo[] {
  return (j.runs ?? []).slice(0, limit).map((r) => ({ at: r.at, outcome: r.unknown ? "unknown" : r.code === undefined ? "running" : r.cancelled ? "stopped" : r.code === 0 ? "fine" : "failed", ...(r.due !== undefined ? { due: r.due } : {}), ...(r.said ? { said: r.said } : {}) }));
}

const anchor = (j: Job): number => Math.max(j.lastRun ?? j.created, j.from ?? 0);

const nextStart = (j: Job, from: number): number => (j.start === undefined ? from + j.every! : j.start + (from < j.start ? 0 : Math.floor((from - j.start) / j.every!) + 1) * j.every!);

export function dueAt(j: Job, now: number): number | undefined {
  if (j.disabled) return undefined;
  const from = anchor(j);
  if (j.at !== undefined) return j.at <= now && from < j.at ? j.at : undefined;
  if (j.every !== undefined) { const t = nextStart(j, from); return t <= now ? t : undefined; }
  const c = parseCron(j.cron);
  return typeof c === "string" ? undefined : dueSince(c, from, now, j.tz);
}

export function nextDue(j: Job, now: number): number | undefined {
  if (j.disabled) return undefined;
  if (j.at !== undefined) return anchor(j) < j.at ? j.at : undefined;
  if (j.every !== undefined) return nextStart(j, anchor(j));
  const c = parseCron(j.cron);
  return typeof c === "string" ? undefined : nextRun(c, now, j.tz);
}

const EVERY: [number, string][] = [[604_800_000, "w"], [86_400_000, "d"], [3_600_000, "h"], [60_000, "m"], [1_000, "s"]];

export function timingText(j: Job): string {
  if (j.every !== undefined) { const [size, unit] = EVERY.find(([n]) => j.every! % n === 0)!; return `every ${j.every / size}${unit}`; }
  if (j.at !== undefined) return `once ${new Date(j.at).toISOString().slice(0, 16).replace("T", " ")} UTC`;
  return j.cron;
}

export function dueJobs(jobs: readonly Job[], now: number): Job[] {
  return jobs.filter((j) => dueAt(j, now) !== undefined);
}
