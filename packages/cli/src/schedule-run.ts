import { NotSaved, OriginWatch, STATE_WORDS, joinedOrigins, saidOf } from "@navvied/engine";
import { dueAt, nextDue, type Job, type ScheduleStore } from "./schedules.ts";

const LOOK_AT_THE_CLOCK_MS = 60_000;
const LIST = "";

export interface Finished { job: Job; code: number | null; text: string; file: string; notKept?: NotSaved; cancelled?: true }

export type RunTask = (job: Job, signal: AbortSignal) => Promise<Finished>;

export interface TaskDesk {
  readonly store: ScheduleStore;
  ask(job: Job, origins?: readonly string[]): Promise<true | string>;
  askToStop(id: string): Promise<true | string>;
}

export interface RunnerOptions { run: RunTask; now?: () => number; changed?: () => void; refused?: (error: NotSaved) => void; ranDue?: (run: Finished) => void }

type Refusal = { refused: NotSaved };

export interface DueRound { runs: Promise<Finished>[]; refused: NotSaved[] }

interface Going { stop: AbortController; origins: readonly string[]; ended: Promise<Finished> | undefined }

const unstarted = (job: Job) => (error: unknown): Finished => {
  process.emitWarning(STATE_WORDS.taskNotRun(job.id, error instanceof Error ? error.message : String(error)));
  return { job, code: null, text: "", file: "" };
};

export class JobRunner implements TaskDesk {
  readonly #going = new Map<string, Going>();
  readonly #due = new Map<string, Promise<Finished>>();
  readonly #refused = new Set<string>();
  #watch: OriginWatch | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #keepsTime = false;

  constructor(readonly store: ScheduleStore, private readonly o: RunnerOptions) {}

  running(id: string): boolean { return this.#going.has(id); }
  get busy(): boolean { return this.#going.size > 0; }

  runningNow(): string[] { return [...this.#going.keys()]; }

  keepTime(): void {
    this.#keepsTime = true;
    this.store.whenSaved(() => this.#arm());
    this.#round();
  }

  start(job: Job, due?: number, startedFor: readonly string[] = []): Promise<Finished> | undefined {
    if (this.#going.has(job.id)) return undefined;
    const stop = new AbortController();
    const began = this.#now();
    if (!this.store.markRun(job.id, began, due)) return undefined;
    const origins = joinedOrigins(job.origins, startedFor);
    const going: Going = { stop, origins, ended: undefined };
    this.#going.set(job.id, going);
    if (origins.length) (this.#watch ??= new OriginWatch(this.store.originBook, () => this.#stopRefused())).hold(origins);
    this.o.changed?.();
    const ended = this.o.run(origins.length ? { ...job, origins } : job, stop.signal)
      .catch(unstarted(job))
      .then((f) => { this.#keepEnd(job.id, f, began); return f; })
      .finally(() => { this.#going.delete(job.id); this.o.changed?.(); this.#arm(); });
    going.ended = ended;
    if (due !== undefined) this.#due.set(job.id, ended);
    return ended;
  }

  takeDue(): { id: string; ended: Promise<Finished> }[] {
    return [...this.#due].map(([id, ended]) => { this.#due.delete(id); return { id, ended }; });
  }

  startDue(): DueRound {
    const refused: NotSaved[] = [];
    const tried = <T>(about: string, work: () => T): T | undefined => {
      const attempt = this.#attempt(about, work);
      if ("value" in attempt) return attempt.value;
      refused.push(attempt.refused);
      this.#tell(attempt.refused);
      return undefined;
    };
    const due = tried(LIST, () => this.#dueNow()) ?? [];
    const runs = due.flatMap(({ job, at }) => tried(job.id, () => this.start(job, at)) ?? []).map((run) => run.then((ended) => { this.o.ranDue?.(ended); return ended; }));
    return { runs, refused };
  }

  async ask(job: Job, origins?: readonly string[]): Promise<true | string> {
    return this.start(job, undefined, origins) ? true : "That job is already running.";
  }

  async askToStop(id: string): Promise<true | string> {
    return this.cancel(id) ? true : "That job is not running here.";
  }

  cancel(id: string): boolean {
    const run = this.#going.get(id);
    run?.stop.abort();
    return run !== undefined;
  }

  async close(): Promise<void> {
    this.#keepsTime = false;
    clearTimeout(this.#timer);
    const going = [...this.#going.values()];
    for (const run of going) run.stop.abort();
    await Promise.all(going.map((run) => run.ended));
    this.#watch?.release();
  }

  #now(): number { return (this.o.now ?? Date.now)(); }

  #tell(error: NotSaved): void {
    (this.o.refused ?? ((e: NotSaved) => { process.emitWarning(`${e.message} (${e.path})`); }))(error);
  }

  #dueNow(): { job: Job; at: number }[] {
    const now = this.#now();
    this.store.closeLost((id) => this.#going.has(id));
    return this.store.list().flatMap((job) => { const at = dueAt(job, now); return at === undefined ? [] : [{ job, at }]; });
  }

  #round(): void {
    try { this.startDue(); } catch (error) {
      process.emitWarning(`the due scheduled tasks could not be started (${error instanceof Error ? error.message : String(error)})`);
    }
    this.#arm();
  }

  #arm(): void {
    clearTimeout(this.#timer);
    if (!this.#keepsTime) return;
    this.#timer = setTimeout(() => this.#round(), this.#untilTheNextRound());
    this.#timer.unref?.();
  }

  #untilTheNextRound(): number {
    if (this.#refused.has(LIST)) return LOOK_AT_THE_CLOCK_MS;
    const now = this.#now();
    let jobs: Job[];
    try { jobs = this.store.list(); } catch (error) {
      if (!(error instanceof NotSaved)) throw error;
      return LOOK_AT_THE_CLOCK_MS;
    }
    const waits = jobs.filter((job) => !this.#going.has(job.id) && !this.#refused.has(job.id))
      .flatMap((job) => { const at = dueAt(job, now) ?? nextDue(job, now); return at === undefined ? [] : [Math.max(0, at - now)]; });
    return Math.min(LOOK_AT_THE_CLOCK_MS, ...waits);
  }

  #keepEnd(id: string, f: Finished, began: number): void {
    if (f.notKept) this.#tell(f.notKept);
    try { this.store.finished(id, f.code, f.file || undefined, this.#now(), f.cancelled === true, saidOf(f.text), began); } catch (error) {
      if (!(error instanceof NotSaved)) throw error;
      this.#tell(error);
    }
  }

  #attempt<T>(about: string, work: () => T): { value: T } | Refusal {
    try {
      const value = work();
      this.#refused.delete(about);
      return { value };
    } catch (error) {
      if (!(error instanceof NotSaved)) throw error;
      this.#refused.add(about);
      return { refused: error };
    }
  }

  #stopRefused(): void {
    for (const run of this.#going.values()) if (!this.store.originBook.allows(run.origins)) run.stop.abort();
  }
}
