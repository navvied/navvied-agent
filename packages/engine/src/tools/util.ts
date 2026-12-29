import { SEQUENCE } from "../screen.ts";
import { ChildEnv, spawn, type ChildProcess } from "../process-start.ts";
import { closeSync, mkdirSync, mkdtempSync, openSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { groupAlive, usesProcessGroups } from "../platform.ts";
import { killFamily } from "../process-table.ts";
import { OutputText } from "../output-text.ts";
import { expandHome, followed, homeFrom } from "../where.ts";
import { handChild, handStdio, type Hand } from "../sandbox/handshake.ts";

export type Args = Record<string, unknown>;

export const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
export const num = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

export const abs = (cwd: string, p: unknown, home?: string): string => resolve(cwd, expandHome(str(p), home ?? homeFrom()));

export function place(ctx: { cwd: string; root?: string; home?: string }, p: unknown): string {
  const full = abs(ctx.cwd, p, ctx.home);
  if (!ctx.root) return full;
  const inside = relative(followed(ctx.root), followed(full));
  if (inside === ".." || inside.startsWith(`..${"/"}`) || inside.startsWith("..\\") || isAbsolute(inside)) throw new Error(`that is outside the folder this conversation may use (${ctx.root})`);
  return full;
}

export const missing = (ctx: { likely?: readonly string[] }, path: string, next: string): string => `Error: ${path} does not exist. ${ctx.likely?.length ? `Did you mean ${ctx.likely.join(", ")}?` : next}`;

export const MAX_OUTPUT = 30_000;

export const outputBudget = (window: number | undefined): number => Math.min(MAX_OUTPUT, Math.max(6_000, Math.round((window ?? 200_000) * 0.12)));

export const READ_MOST = 60_000;
const READ_SHARE = 0.5;
export const readBudget = (window: number | undefined): number => Math.min(READ_MOST, Math.max(6_000, Math.round((window ?? 200_000) * READ_SHARE)));
const HEAD_SHARE: Record<string, number> = { Read: 0.7, Bash: 0.3 };
const LAST_NUMBERED = /(?:^|\n) *(\d+)\t[^\n]*$/;

function firstWholeLines(text: string, budget: number): string | undefined {
  const head = text.slice(0, text.lastIndexOf("\n", budget)), last = LAST_NUMBERED.exec(head);
  return last ? `${head}\n[shown up to line ${last[1]}: go on with offset ${Number(last[1]) + 1}]` : undefined;
}

export function withinBudget(tool: string, text: string, window: number | undefined): string {
  return cutTo(tool, text, tool === "Read" ? readBudget(window) : outputBudget(window));
}

const NEVER_SHORTER_THAN = 2_000, TOGETHER_LEAST = 12_000, TOGETHER_MOST = 200_000;
export const togetherBudget = (window: number | undefined): number => Math.min(TOGETHER_MOST, Math.max(TOGETHER_LEAST, window ?? TOGETHER_MOST));

export function withinTogether(results: readonly { tool: string; text: string }[], budget: number): string[] {
  let left = budget, share = Infinity;
  const lengths = results.map((r) => r.text.length).sort((a, b) => a - b);
  for (const [i, length] of lengths.entries()) {
    const fair = Math.floor(left / (lengths.length - i));
    if (length > fair) { share = Math.max(NEVER_SHORTER_THAN, fair); break; }
    left -= length;
  }
  return results.map(({ tool, text }) => (text.length > share ? cutTo(tool, text, share) : text));
}

function cutTo(tool: string, text: string, budget: number): string {
  if (text.length <= Math.ceil(budget * 1.25)) return text;
  const lines = tool === "Read" ? firstWholeLines(text, budget) : undefined;
  if (lines) return lines;
  return `${clip(text, budget, HEAD_SHARE[tool] ?? 0.5)}\n[the result was cut to fit: ask for less (a narrower pattern, a path or glob, offset and limit)]`;
}

export function firstLines(text: string, most: number, what: string, hint: string): string {
  const lines = text.split("\n");
  if (lines.length <= most) return text;
  return `${lines.slice(0, most).join("\n")}\n[${lines.length} ${what}, ${most} shown: ${hint}]`;
}
const STOP_GRACE_MS = 1500;
const EXIT_GRACE_MS = 400;
const LEFT_SETTLE_MS = 300;
export const QUIET_ENV = { TERM: "dumb", NO_COLOR: "1", PAGER: "cat", GIT_PAGER: "cat", GIT_EDITOR: "true", GIT_TERMINAL_PROMPT: "0" } as const;

export function clip(text: string, max = MAX_OUTPUT, headShare = 0.6): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * headShare), tail = max - head;
  return `${text.slice(0, head)}\n… [${text.length - max} characters omitted] …\n${text.slice(text.length - tail)}`;
}

export const SPILL_DIR = join(tmpdir(), "navvied-output");

export function spill(text: string): string | undefined {
  try {
    mkdirSync(SPILL_DIR, { recursive: true });
    const file = join(mkdtempSync(join(SPILL_DIR, "o-")), "output.txt");
    writeFileSync(file, text, { mode: 0o600 });
    return file;
  } catch { return undefined; }
}

const SEQUENCES = new RegExp(SEQUENCE.source, "gs");

export function cleanOutput(text: string): string {
  return text
    .replace(SEQUENCES, "")
    .replace(/\r\n/g, "\n")
    .split("\n").map((line) => line.slice(line.lastIndexOf("\r") + 1)).join("\n");
}

const WHOLE = 1_000_000;
export const FILE_MOST = 64 * 1024 * 1024;
const KEEP_HEAD = 50_000, KEEP_TAIL = 150_000;

export class Capture {
  #head = "";
  #tail = "";
  #total = 0;
  #fd: number | undefined;
  file: string | undefined;
  cut = false;
  #written = 0;

  constructor(private readonly whole: number = WHOLE) {}

  push(text: string): void {
    this.#total += text.length;
    if (this.#fd === undefined) {
      this.#head += text;
      if (this.#total > this.whole) this.#overflow();
      return;
    }
    this.#write(text);
    this.#tail = (this.#tail + text).slice(-KEEP_TAIL);
  }

  #overflow(): void {
    const all = this.#head;
    try {
      this.file = join(mkdtempSync(join(tmpdir(), "navvied-output-")), "output.txt");
      this.#fd = openSync(this.file, "w", 0o600);
      this.#write(all);
    } catch { this.file = undefined; this.#fd = undefined; this.#head = all.slice(0, KEEP_HEAD) + all.slice(-KEEP_TAIL); return; }
    this.#head = all.slice(0, KEEP_HEAD);
    this.#tail = all.slice(-KEEP_TAIL);
  }

  #write(text: string): void {
    if (this.#written >= FILE_MOST) { this.cut = true; return; }
    this.#written += text.length;
    try { writeSync(this.#fd!, text); } catch { }
  }

  text(): string { return this.#fd === undefined ? this.#head : `${this.#head}\n${this.#tail}`; }

  close(): void {
    if (this.#fd === undefined) return;
    try { closeSync(this.#fd); } catch { }
    this.#fd = undefined;
    this.#head = `${this.#head}\n${this.#tail}`; this.#tail = "";
  }
}

export interface RunResult { output: string; code: number | null; timedOut: boolean; interrupted: boolean; ranOut?: "silence" | "time" | "message" | "left"; signal?: string; adopted?: boolean; file?: string; fileCut?: true }

export function run(argv: string[], opts: { cwd: string; signal: AbortSignal; timeoutMs: number; overdue?: AbortSignal; idleMs?: number; maxOutput?: number; env?: ChildEnv; onChunk?: (text: string) => void; onSpawn?: (child: ChildProcess) => void; hand?: Hand; onTimeout?: (child: ChildProcess, printed: string) => boolean; onLeft?: (child: ChildProcess, code: number | null, printed: string) => boolean }): Promise<RunResult> {
  return new Promise((done) => {
    const [cmd, ...args] = argv;
    if (!cmd) return done({ output: "Error: empty command", code: null, timedOut: false, interrupted: false });
    if (opts.signal.aborted) return done({ output: "", code: null, timedOut: false, interrupted: true });
    const child = spawn(cmd, args, { cwd: opts.cwd, env: (opts.env ?? ChildEnv.scrubbed()).with(QUIET_ENV), detached: usesProcessGroups(), windowsHide: true, stdio: handStdio(["ignore", "pipe", "pipe"], opts.hand) });
    handChild(child, opts.hand);
    opts.onSpawn?.(child);
    const output = new Capture(opts.maxOutput);
    let timedOut = false, interrupted = false, settled = false, adopted = false, ranOut: RunResult["ranOut"];
    const stop = () => { killFamily(child); const grace = setTimeout(() => finish(null), STOP_GRACE_MS); grace.unref?.(); };
    const fire = (why: "silence" | "time" | "message"): void => {
      if (timedOut || settled || interrupted) return;
      timedOut = true;
      ranOut = why;
      if (!opts.onTimeout?.(child, output.text())) return stop();
      child.stdout.off("data", collect);
      child.stderr.off("data", collect);
      adopted = true;
      finish(null);
    };
    let timer = setTimeout(() => fire(opts.idleMs ? "silence" : "time"), opts.idleMs ?? opts.timeoutMs);
    const ceiling = opts.idleMs ? setTimeout(() => fire("time"), opts.timeoutMs) : undefined;
    const onMessage = (): void => fire("message");
    opts.overdue?.addEventListener("abort", onMessage, { once: true });
    const onAbort = () => { interrupted = true; stop(); };
    opts.signal.addEventListener("abort", onAbort, { once: true });
    const reading = new Map([[child.stdout, new OutputText()], [child.stderr, new OutputText()]]);
    const collect = function (this: typeof child.stdout, d: Buffer): void {
      const text = reading.get(this)!.push(d);
      output.push(text);
      opts.onChunk?.(text);
      if (opts.idleMs && !settled) { clearTimeout(timer); timer = setTimeout(() => fire("silence"), opts.idleMs); }
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    if (opts.overdue?.aborted) queueMicrotask(onMessage);
    const finish = (code: number | null, extra = "", signal?: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(ceiling);
      opts.signal.removeEventListener("abort", onAbort);
      opts.overdue?.removeEventListener("abort", onMessage);
      if (!adopted) for (const read of reading.values()) output.push(read.end());
      output.push(extra);
      output.close();
      done({ output: output.text(), code, timedOut, interrupted, ...(ranOut ? { ranOut } : {}), ...(signal && !timedOut && !interrupted ? { signal } : {}), ...(adopted ? { adopted } : {}), ...(output.file ? { file: output.file, ...(output.cut ? { fileCut: true } : {}) } : {}) });
    };
    const ended = (code: number | null, signal?: string | null): void => {
      if (settled || timedOut || interrupted || !opts.onLeft || !groupAlive(child.pid)) return finish(code, "", signal);
      const until = Date.now() + LEFT_SETTLE_MS;
      const look = (): void => {
        if (settled) return;
        if (groupAlive(child.pid) && Date.now() < until) { setTimeout(look, 20).unref?.(); return; }
        if (groupAlive(child.pid) && !interrupted && opts.onLeft!(child, code, output.text())) { child.stdout.off("data", collect); child.stderr.off("data", collect); adopted = true; ranOut = "left"; }
        finish(code, "", signal);
      };
      look();
    };
    child.on("close", (code, signal) => ended(code, signal));
    child.on("exit", (code) => { const grace = setTimeout(() => ended(code), EXIT_GRACE_MS); grace.unref?.(); });
    child.on("error", (e) => finish(null, `Error: ${e.message}`));
  });
}
