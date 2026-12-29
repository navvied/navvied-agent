import { changeIfPossible, writeAtomically } from "./state-file.ts";
import { ChildEnv, spawn, type ChildProcess } from "./process-start.ts";
import { closeSync, fstatSync, mkdirSync, mkdtempSync, openSync, readSync, readdirSync, rmSync, statSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EngineEvent } from "@navvied/protocol";
import { groupAlive, inTerminal, processStart, usesProcessGroups } from "./platform.ts";
import { askFamilyToQuit, killFamily, useOf, type Process } from "./process-table.ts";
import { OutputText } from "./output-text.ts";
import type { Screen } from "./screen.ts";
import { isOrphan, sweep, track } from "./orphans.ts";
import { readRecord } from "./job-record.ts";
import { isFlag, isNumber, isText, listOf, optional, shaped } from "./state-shape.ts";
import { spawnPty } from "./pty.ts";
import { handChild, handStdio, type Hand } from "./sandbox/handshake.ts";
import { Redactor, redact } from "./redact.ts";
import { keyBytes } from "./terminal-keys.ts";
import { QUIET_ENV, cleanOutput } from "./tools/util.ts";

export type JobStatus = "running" | "done" | "failed" | "stopped";

export interface JobView { id: string; title: string; command?: string; status: JobStatus; code: number | null; startedAt: number }

const KEEP = 400_000;
export const KEPT_FINISHED = 16;
export const LOG_MOST = 64 * 1024 * 1024;
const QUIT_MS = 3000;
const STOP_GRACE_MS = 1500;
const PUMP_MS = 100, SLOWEST_PUMP_MS = 1000, WATCH_MS = 1000;
const SETTLED_MS = 250;
const READ_BYTES = 1 << 20;
const PASTE_START = "\x1b[200~", PASTE_END = "\x1b[201~";
const APPENDS_TO_LOG = process.platform !== "win32";
const READS_AT_ONCE = 16, READS_AT_THE_END = LOG_MOST / READ_BYTES + 1;
const FORGET_AFTER_MS = 3 * 24 * 3_600_000;
const alive = new Set<Jobs>();
const dying = new Set<Promise<void>>();
let guarded = false;

function guard(): void {
  if (guarded) return;
  guarded = true;
  process.on("exit", () => { for (const jobs of alive) jobs.stopAll(); });
  for (const [name, code] of [["SIGTERM", 143], ["SIGHUP", 129]] as const) process.once(name, () => { for (const jobs of alive) jobs.stopAll(); process.exit(code); });
}

interface Proc { pid: number | undefined; quit(): Process[]; kill(known?: readonly Process[]): void; write?(text: string): boolean; end?(): boolean; screen?: Screen }

interface Job extends JobView {
  gone: Promise<void>;
  reported: Promise<void>;
  report: () => void; interactive: boolean; proc: Proc; output: string; dropped: number; read: number; ended: boolean;
  told: boolean; endedAt?: number;
  safe: Redactor;
  wake: boolean;
  watch?: string; hits: number; hit?: string; partial: string;
  origins: readonly string[]; disowned?: true;
  record?: string; file?: string; fd?: number; offset: number; reader: OutputText; timer?: ReturnType<typeof setTimeout>; pace: number; fileCut?: true;
  idle: number; cpuMs?: number;
}

interface Saved { origins?: readonly string[]; id: string; session: string; title: string; argv: string[]; pid: number; start: string; startedAt: number; file: string; wake: boolean; watch?: string }

interface JobOrigins {
  atWork(): readonly string[];
  allows(origins: readonly string[]): boolean;
  hold(origins: readonly string[]): void;
}

const isJobRecord = shaped({ id: isText, session: isText, title: isText, argv: listOf(isText), pid: isNumber, start: isText, startedAt: isNumber, file: isText, wake: isFlag, watch: optional(isText) });

export interface JobsOptions {
  dir?: string;
  session?: string;
  env?: () => ChildEnv;
  onNews?: () => void;
  origins?: JobOrigins;
  wake?: boolean;
  startOf?: (pid: number) => string | undefined;
}

export interface News { id: string; status: JobStatus; code: number | null; ms: number; wake: boolean; ended: boolean; hit?: string; hits?: number; title: string }

export interface JobRead {
  view: JobView; output: string; skipped: number; ports: number[]; file?: string; fileCut?: true; wakes: boolean; nudge: boolean;
  screen?: { text: string; row: number; column: number };
  use?: { processes: number; cpuMs: number; memory: number; since?: number };
}

const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

export class Jobs {
  readonly #jobs = new Map<string, Job>();
  #next = 1;
  #folder: string | undefined;
  #session: string | undefined;

  constructor(private readonly emit: (e: EngineEvent) => void, readonly now: () => number = Date.now, private readonly o: JobsOptions = {}) {
    this.#session = o.session;
    alive.add(this);
    guard();
  }

  get wakes(): boolean { return this.o.wake === true; }

  #dir(): string {
    if (!this.#folder) { this.#folder = this.o.dir ?? mkdtempSync(join(tmpdir(), "navvied-jobs-")); mkdirSync(this.#folder, { recursive: true, mode: 0o700 }); }
    return this.#folder;
  }
  #path = (id: string, ext: string): string => join(this.#dir(), `${this.#session ?? "x"}-${id}.${ext}`);
  #env = (extra?: Record<string, string>): ChildEnv => (this.o.env?.() ?? ChildEnv.scrubbed()).with({ ...QUIET_ENV, ...extra });

  start(argv: string[], cwd: string, title: string, env?: Record<string, string>, interactive = false, notify?: string, hand?: Hand, command?: string): JobView {
    const id = `job${this.#next++}`;
    const job = this.#make(id, title, interactive, "", false, notify);
    if (command) job.command = command;
    if (interactive) {
      let exited = (): void => {};
      job.gone = new Promise<void>((resolve) => { exited = resolve; });
      const pty = spawnPty(argv, { cwd, env: this.#env({ ...env, TERM: "xterm-256color", COLUMNS: "100", LINES: "30" }), onData: (text) => this.#feed(job, text), onExit: (code) => { exited(); this.#end(job, code); }, ...(hand ? { hand } : {}) });
      if (pty) job.proc = { pid: pty.pid, screen: pty.screen, quit: () => pty.quit(), kill: (known) => pty.kill(known), write: (t) => pty.write(t), end: () => pty.write("\x04") };
      else { exited(); this.#spawnPiped(job, (hand ? undefined : inTerminal(argv)) ?? argv, cwd, env, hand); }
      void job.gone.then(this.track(job.proc.pid));
    } else this.#spawnToFile(job, argv, cwd, env, hand);
    return this.#announce(job);
  }

  track(pid: number | undefined): () => void { return track(this.#dir(), pid, this.o.startOf); }

  adopt(child: ChildProcess, title: string, printed: string): JobView {
    const job = this.#make(`job${this.#next++}`, title, false, printed, true);
    this.#attach(job, child);
    return this.#announce(job);
  }

  adoptLeft(child: ChildProcess, code: number | null, title: string, printed: string): JobView {
    const job = this.#make(`job${this.#next++}`, title, false, printed, true);
    const pid = child.pid;
    job.proc = { pid, quit: () => askFamilyToQuit(child), kill: (known) => killFamily(child, known) };
    this.#collect(job, child);
    job.gone = this.#over(job, pid, code);
    return this.#announce(job);
  }

  #over(job: Job, pid: number | undefined, code: number | null): Promise<void> {
    if (!groupAlive(pid)) { this.#end(job, code); return Promise.resolve(); }
    return new Promise<void>((resolve) => {
      const watch = setInterval(() => {
        if (!job.ended && groupAlive(pid)) return;
        clearInterval(watch);
        this.#end(job, code);
        resolve();
      }, PUMP_MS);
      watch.unref?.();
    });
  }

  #make(id: string, title: string, interactive: boolean, printed: string, shown: boolean, notify?: string): Job {
    const safe = new Redactor();
    const first = printed ? safe.push(printed) + safe.end() : "";
    let report = (): void => {};
    const reported = new Promise<void>((resolve) => { report = resolve; });
    const job: Job = { gone: Promise.resolve(), reported, report, id, title, interactive, status: "running", code: null, startedAt: this.now(), proc: { pid: undefined, quit: () => [], kill() {} }, origins: this.o.origins?.atWork() ?? [], output: first, dropped: 0, read: shown ? first.length : 0, ended: false, told: false, safe, wake: notify !== "off", ...(notify && notify !== "off" ? { watch: notify.toLowerCase() } : {}), hits: 0, partial: "", offset: 0, reader: new OutputText(), pace: PUMP_MS, idle: 0 };
    this.#jobs.set(id, job);
    return job;
  }

  #announce(job: Job): JobView {
    this.emit({ ev: "job", id: job.id, title: job.title, status: "running", startedAt: job.startedAt });
    return view(job);
  }

  #spawnToFile(job: Job, argv: string[], cwd: string, env?: Record<string, string>, hand?: Hand): void {
    const [cmd, ...args] = argv;
    job.file = this.#path(job.id, "log");
    writeFileSync(job.file, "", { mode: 0o600 });
    const out = openSync(job.file, APPENDS_TO_LOG ? "a" : "w", 0o600);
    let child: ChildProcess;
    try { child = spawn(cmd ?? "", args, { cwd, env: this.#env(env), detached: usesProcessGroups(), windowsHide: true, stdio: handStdio(["ignore", out, out], hand) }); } finally { closeSync(out); }
    handChild(child, hand);
    job.fd = openSync(job.file, "r");
    this.#attach(job, child);
    this.#follow(job, () => true);
    const start = child.pid !== undefined ? (this.o.startOf ?? processStart)(child.pid) : undefined;
    if (child.pid !== undefined && start !== undefined && this.#session && this.o.dir) this.#save(job, { pid: child.pid, start, argv });
  }

  #spawnPiped(job: Job, argv: string[], cwd: string, env?: Record<string, string>, hand?: Hand): void {
    const [cmd, ...args] = argv;
    const child = spawn(cmd ?? "", args, { cwd, env: this.#env(env), detached: usesProcessGroups(), windowsHide: true, stdio: handStdio(["pipe", "pipe", "pipe"], hand) });
    handChild(child, hand);
    this.#attach(job, child);
  }

  #attach(job: Job, child: ChildProcess): void {
    job.gone = new Promise<void>((resolve) => { if (child.exitCode !== null || child.signalCode !== null) resolve(); else { child.once("exit", () => resolve()); child.once("error", () => resolve()); } });
    job.proc = {
      pid: child.pid,
      quit: () => askFamilyToQuit(child),
      kill: (known) => killFamily(child, known),
      ...(child.stdin ? { write: (t: string) => { try { child.stdin!.write(t); return child.stdin!.writable; } catch { return false; } }, end: () => { try { child.stdin?.end(); return true; } catch { return false; } } } : {}),
    };
    this.#collect(job, child);
    child.on("error", (e) => { this.#feed(job, `Error: ${e.message}\n`); this.#end(job, null); });
    child.on(job.fd !== undefined ? "exit" : "close", (code) => { void this.#over(job, child.pid, code); });
  }

  #collect(job: Job, child: ChildProcess): void {
    for (const stream of [child.stdout, child.stderr]) {
      if (!stream) continue;
      const reader = new OutputText();
      stream.on("data", (d: Buffer) => this.#feed(job, reader.push(d)));
      stream.once("end", () => this.#feed(job, reader.end()));
    }
  }

  #follow(job: Job, still: () => boolean): void {
    if (job.ended) return;
    job.timer = setTimeout(() => {
      const before = job.offset;
      this.#pump(job);
      if (!still()) { this.#end(job, null, true); return; }
      job.pace = job.offset === before ? Math.min(SLOWEST_PUMP_MS, job.pace * 2) : PUMP_MS;
      this.#follow(job, still);
    }, job.pace);
    job.timer.unref?.();
  }

  turnTo(session: string): void {
    if (session === this.#session) return;
    const before = [...this.#jobs.values()];
    this.stopAll();
    this.#jobs.clear();
    this.#session = session;
    const gone = Promise.all(before.map((job) => job.gone)).then(() => undefined);
    dying.add(gone);
    void gone.finally(() => dying.delete(gone));
    this.recover();
  }

  recover(): void {
    const { dir } = this.o, session = this.#session;
    if (!dir || !session) return;
    sweep(dir, this.o.startOf);
    let files: string[];
    try { files = readdirSync(dir); } catch { return; }
    for (const name of files) {
      if (isOrphan(name)) continue;
      const file = join(dir, name);
      try { if (this.now() - statSync(file).mtimeMs > FORGET_AFTER_MS && !this.#stillRuns(file.replace(/\.[^.]+$/, ".json"))) { rmSync(file, { force: true }); continue; } } catch { continue; }
      if (!name.startsWith(`${session}-`) || !name.endsWith(".json")) continue;
      const rec = readRecord<Saved>(file, isJobRecord);
      if (!rec) continue;
      if (rec.session !== session || this.#jobs.has(rec.id)) continue;
      this.#next = Math.max(this.#next, Number(rec.id.slice(3)) + 1 || this.#next);
      this.#takeBack(rec);
    }
  }

  #stillRuns(record: string): boolean {
    const rec = readRecord<Saved>(record, isJobRecord);
    return rec !== undefined && (this.o.startOf ?? processStart)(rec.pid) === rec.start;
  }

  #takeBack(rec: Saved): void {
    const job = this.#make(rec.id, rec.title, false, "", false, rec.wake ? rec.watch : "off");
    job.origins = rec.origins ?? [];
    if (job.origins.length && !this.o.origins?.allows(job.origins)) job.disowned = true;
    else this.o.origins?.hold(job.origins);
    job.startedAt = rec.startedAt;
    job.record = this.#path(rec.id, "json");
    job.file = rec.file;
    try {
      const size = statSync(rec.file).size;
      job.offset = Math.max(0, size - KEEP);
      job.dropped = job.offset;
      job.reader = new OutputText(job.offset > 0);
      job.fd = openSync(rec.file, "r");
      this.#pump(job);
    } catch { }
    const startOf = this.o.startOf ?? processStart;
    const still = (): boolean => { try { process.kill(rec.pid, 0); } catch { return false; } return startOf(rec.pid) === rec.start; };
    const same = { pid: rec.pid, kill: (signal?: NodeJS.Signals): boolean => process.kill(rec.pid, signal) };
    job.proc = { pid: rec.pid, quit: () => (still() ? askFamilyToQuit(same) : []), kill: (known) => { if (still()) killFamily(same, known); else for (const p of known ?? []) if (startOf(p.pid) === p.start) try { process.kill(p.pid, "SIGKILL"); } catch { } } };
    this.emit({ ev: "job", id: job.id, title: job.title, status: "running", startedAt: job.startedAt });
    if (!still()) { this.#end(job, null, true); return; }
    job.pace = SLOWEST_PUMP_MS;
    this.#follow(job, still);
    job.gone = new Promise<void>((resolve) => { const t = setInterval(() => { if (!still()) { clearInterval(t); resolve(); } }, WATCH_MS); t.unref?.(); });
    if (job.disowned) this.#halt(job);
  }

  #save(job: Job, p: { pid: number; start: string; argv: string[] }): void {
    const rec: Saved = { id: job.id, session: this.#session!, title: job.title, argv: p.argv, pid: p.pid, start: p.start, startedAt: job.startedAt, file: job.file!, wake: job.wake, ...(job.watch ? { watch: job.watch } : {}), ...(job.origins.length ? { origins: job.origins } : {}) };
    const file = job.record = this.#path(job.id, "json");
    changeIfPossible(file, () => writeAtomically(file, JSON.stringify(rec), { durable: false }));
  }

  #forget(job: Job): void { if (job.record) try { unlinkSync(job.record); } catch { } }

  #pump(job: Job, final = false): void {
    if (job.fd === undefined) return;
    try {
      for (let round = 0; round < (final ? READS_AT_THE_END : READS_AT_ONCE); round++) {
        const size = fstatSync(job.fd).size;
        if (size <= job.offset) break;
        if (size - job.offset > LOG_MOST) this.#skipTo(job, size - KEEP);
        const buf = Buffer.allocUnsafe(Math.min(size - job.offset, READ_BYTES));
        const n = readSync(job.fd, buf, 0, buf.length, job.offset);
        if (n <= 0) break;
        job.offset += n;
        this.#feed(job, job.reader.push(buf.subarray(0, n)));
      }
      if (APPENDS_TO_LOG && job.file && job.offset > LOG_MOST && fstatSync(job.fd).size <= job.offset) { truncateSync(job.file, 0); job.offset = 0; job.fileCut = true; }
      if (final) this.#feed(job, job.reader.end());
    } catch { }
  }

  #skipTo(job: Job, offset: number): void {
    job.dropped += offset - job.offset + job.output.length;
    job.output = "";
    job.offset = offset;
    job.reader = new OutputText(true);
  }

  #feed(job: Job, raw: string): void { this.#append(job, job.safe.push(raw)); }

  #append(job: Job, text: string): void {
    job.output += text;
    if (job.output.length > KEEP) { const cut = job.output.length - KEEP; job.output = job.output.slice(cut); job.dropped += cut; }
    if (job.watch === undefined || !text) return;
    const lines = (job.partial + text).split("\n");
    job.partial = (lines.pop() ?? "").slice(-1000);
    const found = lines.map(cleanOutput).filter((l) => l.toLowerCase().includes(job.watch!));
    if (!found.length) return;
    const first = job.hit === undefined;
    job.hit = found.at(-1)!.trim().slice(0, 200);
    job.hits += found.length;
    if (first) this.o.onNews?.();
  }

  forgetFinished(): void {
    const finished = [...this.#jobs].filter(([, job]) => job.status !== "running");
    for (const [id] of finished.slice(0, Math.max(0, finished.length - KEPT_FINISHED))) this.#jobs.delete(id);
  }

  news(): News[] {
    return this.#owned().filter((j) => (j.ended && !j.told) || j.hit !== undefined).map((j) => ({ id: j.id, title: j.title, status: j.status, code: j.code, ms: (j.endedAt ?? this.now()) - j.startedAt, wake: j.wake, ended: j.ended && !j.told, ...(j.hit !== undefined ? { hit: j.hit, hits: j.hits } : {}) }));
  }

  told(ids: readonly string[]): void { for (const id of ids) { const job = this.#jobs.get(id); if (job) { if (job.ended) job.told = true; job.hit = undefined; job.hits = 0; } } }

  originsBehind(ids: readonly string[]): readonly string[] {
    return [...new Set(ids.flatMap((id) => this.#jobs.get(id)?.origins ?? []))];
  }

  stopRevoked(): void {
    for (const job of this.#jobs.values()) if (this.#isDisowned(job)) this.#halt(job);
  }

  #isDisowned(job: Job): boolean {
    return job.disowned === true || this.o.origins?.allows(job.origins) === false;
  }

  #owned(): Job[] {
    return [...this.#jobs.values()].filter((job) => !this.#isDisowned(job));
  }

  #ownedBy(id: string): Job | undefined {
    const job = this.#jobs.get(id);
    return job && !this.#isDisowned(job) ? job : undefined;
  }

  tail(id: string, lines = 20, chars = 1500): string {
    const job = this.#ownedBy(id);
    return job ? cleanOutput(job.output).trimEnd().split("\n").slice(-lines).join("\n").slice(-chars) : "";
  }

  list(): JobView[] { return this.#owned().map(view); }

  get running(): number { return [...this.#jobs.values()].filter((j) => j.status === "running").length; }

  get typable(): number { return [...this.#jobs.values()].filter((j) => j.status === "running" && j.interactive && j.proc.write).length; }

  type(id: string, text: string): boolean {
    const job = this.#ownedBy(id);
    return !!job && job.interactive && job.status === "running" && job.proc.write?.(text) === true;
  }

  typeText(id: string, text: string): boolean {
    const asked = text.includes("\n") && this.#ownedBy(id)?.proc.screen?.bracketedPaste;
    return this.type(id, asked ? `${PASTE_START}${text.replaceAll(PASTE_END, "")}${PASTE_END}` : text);
  }

  endInput(id: string): boolean {
    const job = this.#ownedBy(id);
    return !!job && job.interactive && job.status === "running" && job.proc.end?.() === true;
  }

  read(id: string, patient = false): JobRead | undefined {
    const job = this.#ownedBy(id);
    if (!job) return undefined;
    this.#pump(job);
    if (job.ended) job.told = true;
    job.hit = undefined;
    job.hits = 0;
    const from = Math.max(0, job.read - job.dropped);
    const skipped = Math.max(0, job.dropped - job.read);
    const output = job.output.slice(from);
    const running = job.status === "running";
    job.read = job.dropped + job.output.length;
    job.idle = patient || output || !running ? 0 : job.idle + 1;
    const screen = running ? this.#screenOf(job, output) : undefined;
    const use = running && !output ? this.#useOf(job) : undefined;
    return {
      view: view(job), output, skipped, ports: running ? portsIn(job.output) : [], wakes: job.wake && this.o.wake === true, nudge: job.idle === 2,
      ...(job.file ? { file: job.file } : {}), ...(job.fileCut ? { fileCut: true } : {}), ...(screen ? { screen } : {}), ...(use ? { use } : {}),
    };
  }

  #screenOf(job: Job, output: string): JobRead["screen"] {
    const screen = job.proc.screen;
    if (!screen?.takeDrawn() || (!screen.full && output.split("\n").length > screen.rows)) return undefined;
    return { text: redact(screen.text()), ...screen.cursor };
  }

  #useOf(job: Job): JobRead["use"] {
    const now = useOf(job.proc.pid);
    if (!now) return undefined;
    const since = job.cpuMs === undefined ? undefined : Math.max(0, now.cpuMs - job.cpuMs);
    job.cpuMs = now.cpuMs;
    return { ...now, ...(since === undefined ? {} : { since }) };
  }

  async waitFor(id: string, ms: number, signal: AbortSignal, until?: string): Promise<void> {
    const job = this.#ownedBy(id);
    if (!job) return;
    if (job.cpuMs === undefined && job.status === "running") this.#useOf(job);
    const end = this.now() + ms, needle = until?.toLowerCase();
    const shown = (): string => job.output + (job.proc.screen?.text() ?? "");
    let seen = -1, found = false;
    const waiting = (): boolean => {
      const length = job.dropped + job.output.length;
      if (needle === undefined) return length === job.read;
      if (length !== seen) { seen = length; found = shown().toLowerCase().includes(needle); }
      return !found;
    };
    while (job.status === "running" && waiting() && this.now() < end && !signal.aborted) { this.#pump(job); if (waiting()) await pause(PUMP_MS); }
  }

  async settled(id: string, ms: number, signal: AbortSignal): Promise<void> {
    const job = this.#ownedBy(id), end = this.now() + ms;
    for (let length = -1; job?.status === "running" && this.now() < end && !signal.aborted;) {
      const now = job.dropped + job.output.length;
      if (now === length) return;
      length = now;
      await pause(SETTLED_MS);
    }
  }

  press(id: string, keys: readonly string[]): string | undefined {
    const job = this.#ownedBy(id), application = job?.proc.screen?.applicationKeys;
    const bytes = keys.map((key) => keyBytes(key, application));
    const unknown = keys.find((_, i) => bytes[i] === undefined);
    if (unknown === undefined) this.type(id, job?.proc.screen ? bytes.join("") : bytes.join("").replaceAll("\r", "\n"));
    return unknown;
  }

  stop(id: string, gently = false): JobView | undefined {
    const job = this.#ownedBy(id);
    if (!job) return undefined;
    this.#halt(job, gently);
    return view(job);
  }

  stopAll(): void { for (const job of this.#jobs.values()) this.#halt(job); }

  close(): void {
    this.stopAll();
    alive.delete(this);
    const gone = this.stopped(10_000);
    dying.add(gone);
    void gone.finally(() => dying.delete(gone));
  }

  async stopped(most = 5_000): Promise<void> {
    const all = Promise.all([...this.#jobs.values()].map((j) => j.gone.then(() => j.reported)));
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([all, new Promise<void>((r) => { timer = setTimeout(r, most); })]);
    clearTimeout(timer);
  }

  #halt(job: Job, gently = false): void {
    if (job.status !== "running") return;
    job.status = "stopped";
    this.#forget(job);
    const ask = gently && usesProcessGroups() && job.proc.pid !== undefined;
    const family = ask ? job.proc.quit() : [];
    if (!ask) job.proc.kill();
    const force = (): void => { if (!job.ended || family.length) job.proc.kill(family); setTimeout(() => this.#end(job, null), STOP_GRACE_MS).unref(); };
    if (ask) setTimeout(force, QUIT_MS).unref(); else force();
  }

  #end(job: Job, code: number | null, unknown = false): void {
    if (job.ended) return;
    job.ended = true;
    job.endedAt = this.now();
    clearTimeout(job.timer);
    this.#pump(job, true);
    if (job.status === "running") job.status = unknown || code === 0 ? "done" : "failed";
    job.code = code;
    this.#append(job, job.safe.end());
    if (job.partial && job.watch !== undefined) this.#append(job, "\n");
    if (job.fd !== undefined) { try { closeSync(job.fd); } catch { } job.fd = undefined; }
    this.#forget(job);
    const last = lastLine(job.output);
    this.emit({ ev: "job", id: job.id, title: job.title, status: job.status, startedAt: job.startedAt, ...(code !== null ? { code } : {}), ...(last ? { last } : {}) });
    job.report();
    this.o.onNews?.();
  }
}

export async function stopAllJobs(): Promise<void> {
  const open = [...alive];
  for (const jobs of open) jobs.stopAll();
  await Promise.all([...open.map((j) => j.stopped()), ...dying]);
}

const view = (j: Job): JobView => ({ id: j.id, title: j.title, ...(j.command ? { command: j.command } : {}), status: j.status, code: j.code, startedAt: j.startedAt });

export function portsIn(output: string): number[] {
  const found = new Set<number>();
  for (const m of output.matchAll(/(?:localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1?\]|\*):(\d{2,5})\b|\bports?\s+(\d{2,5})\b/gi)) {
    const port = Number(m[1] ?? m[2]);
    if (port > 0 && port <= 65535) found.add(port);
  }
  return [...found].slice(0, 5);
}

const lastLine = (output: string): string => (output.trimEnd().split(/\r?\n/).pop() ?? "").slice(0, 200);
