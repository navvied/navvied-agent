import { CloudSchedule, type OriginBook, type ScheduleBackend, type ScheduleInput, type ScheduleJob, type ScheduleRun } from "@navvied/engine";
import { engineDesk } from "./engine-desk.ts";
import type { TaskDesk } from "./schedule-run.ts";
import { MOST_JOBS, ScheduleStore, fieldsOf as fields, nextDue, timingText, type Job, type RunRecord } from "./schedules.ts";

const plain = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
const outcome = (r: RunRecord): ScheduleRun["outcome"] => (r.code === undefined ? "running" : r.code === 0 ? "ok" : "failed");

/** The Schedule tool's jobs on this computer: the file of tasks the person's own list and the `navvied schedule` command use. */
export class ComputerSchedule implements ScheduleBackend {
  readonly about = "It runs only while navvied is open on this computer.";
  readonly maxJobs = MOST_JOBS;

  constructor(private readonly desk: TaskDesk, private readonly o: { cwd: string; chat: boolean; canChange: boolean; now?: () => number; changed?: () => void }) {}

  private get store(): ScheduleStore { return this.desk.store; }

  get canChange(): boolean { return this.o.canChange; }
  now = (): number => (this.o.now ?? Date.now)();

  #view(j: Job): ScheduleJob {
    const last = j.runs?.[0] ?? (j.lastCode !== undefined && j.lastRun !== undefined ? { at: j.lastRun, code: j.lastCode } : undefined);
    const next = nextDue(j, this.now());
    return { id: j.id, name: j.title ?? j.prompt.replace(/\s+/g, " ").slice(0, 40), prompt: j.prompt, when: timingText(j), ...(j.tz ? { tz: j.tz } : {}), mode: j.mode, enabled: !j.disabled, ...(next !== undefined ? { next } : {}), ...(last ? { lastOutcome: outcome(last), lastAt: last.at } : {}) };
  }

  async list(): Promise<ScheduleJob[]> { return this.store.list().map((j) => this.#view(j)); }

  async #done(made: Job | string): Promise<ScheduleJob | string> {
    if (typeof made === "string") return plain(made);
    this.o.changed?.();
    return this.#view(made);
  }

  async create(i: ScheduleInput, origins?: readonly string[]): Promise<ScheduleJob | string> {
    return this.#done(this.store.add({ ...fields(i.timing), ...(i.tz ? { tz: i.tz } : {}), prompt: i.prompt, title: i.name, cwd: this.o.cwd, mode: i.mode, ...(this.o.chat ? { kind: "chat" as const } : {}) }, this.now(), origins));
  }

  async update(id: string, c: Partial<ScheduleInput>, origins?: readonly string[]): Promise<ScheduleJob | string> {
    return this.#done(this.store.update(id, { ...(c.name ? { title: c.name } : {}), ...(c.prompt ? { prompt: c.prompt } : {}), ...(c.timing ? fields(c.timing) : {}), ...(c.tz ? { tz: c.tz } : {}), ...(c.mode ? { mode: c.mode } : {}) }, this.now(), origins));
  }

  async setEnabled(id: string, enabled: boolean, origins?: readonly string[]): Promise<ScheduleJob | string> { return this.#done(this.store.update(id, { enabled }, this.now(), origins)); }

  async remove(id: string): Promise<true | string> {
    if (!this.store.remove(id)) return "That job was not found.";
    this.o.changed?.();
    return true;
  }

  async runs(id: string): Promise<ScheduleRun[] | string> {
    const j = this.store.list().find((x) => x.id === id);
    if (!j) return "That job was not found.";
    return (j.runs ?? []).slice(0, 5).map((r) => ({ at: r.at, outcome: outcome(r), ...(r.due !== undefined ? { due: r.due } : {}), ...(r.cancelled ? { note: "it was stopped before it finished" } : r.file ? { note: `what it said is kept in ${r.file}` } : r.code === null ? { note: r.said ?? "it could not start" } : {}) }));
  }

  async run(id: string, origins?: readonly string[]): Promise<true | string> {
    const job = this.store.list().find((x) => x.id === id);
    return job ? this.desk.ask(job, origins) : "That job was not found.";
  }

  async cancel(id: string): Promise<true | string> {
    return this.desk.askToStop(id);
  }
}

export function scheduleFor(o: { env: Record<string, string | undefined>; file: string; webProxy?: { url: string; token: string } | undefined; cwd: string; chat: boolean; changed?: (() => void) | undefined; desk?: TaskDesk | undefined; lookOnly?: boolean | undefined; originBook: OriginBook }): ScheduleBackend {
  if (o.webProxy) return new CloudSchedule(o.webProxy);
  const desk = o.desk ?? engineDesk(o.env, new ScheduleStore(o.file, o.originBook));
  return new ComputerSchedule(desk, { cwd: o.cwd, chat: o.chat, canChange: o.lookOnly !== true, ...(o.changed ? { changed: o.changed } : {}) });
}
