import { PASSED_CHECKS, PassedChecks } from "../passed-checks.ts";
import { checkRun } from "../declared-checks.ts";
import { staleByCommand } from "../memory.ts";
import { ChildEnv } from "../process-start.ts";
import type { Hand, Launch } from "../sandbox/index.ts";
import { existsSync, readFileSync } from "node:fs";
import { hashOf } from "./file-state.ts";
import { printedFiles } from "./shell-reads.ts";
import { localBackend } from "../backend.ts";
import { shellFor } from "../platform.ts";
import type { JobRead, Jobs } from "../jobs.ts";
import { KEY_NAMES, keyBytes } from "../terminal-keys.ts";
import type { Tool, ToolContext } from "../types.ts";
import { delimiter, relative, resolve } from "node:path";
import { endedIn, inside, realPath, remembering, type ShellState } from "./shell-state.ts";
import { exitNote, maskedNote } from "./shell-notes.ts";
import { personShell } from "../person-shell.ts";
import { onlyLooks } from "../risk.ts";
import { cleanOutput, clip, num, outputBudget, place, run, spill, str } from "./util.ts";

const shell = shellFor();
const SCRIPT_VAR = "NAVVIED_SCRIPT";
const SCRIPT_RUNNER = `__nv_s=$${SCRIPT_VAR}; unset ${SCRIPT_VAR}; eval "$__nv_s"`;
const remembers = shell.name === "bash";

const SILENCE_SECONDS = 45;
const FOREGROUND_SECONDS = 120;
export const heldAtMost = (silence: number): number => Math.max(silence, FOREGROUND_SECONDS);
const INTERRUPTED = "[interrupted]";
const PRINTED_NOTHING = "[exit 0: nothing was printed]";

export const bash: Tool = {
  name: "Bash",
  readOnly: false,
  beside: (a) => (a.run_in_background !== true && onlyLooks(str(a.command)) ? "looks" : undefined),
  description: `Run a ${shell.name} command.${remembers ? " cd (inside the project) and export last across calls." : " Each call starts fresh."} One silent for its timeout goes on as a job.`,
  parameters: {
    type: "object",
    properties: {
      command: { type: "string" },
      cwd: { type: "string" },
      description: { type: "string" },
      timeout: { type: "number", description: "seconds without output, 45 if not given" },
      run_in_background: { type: "boolean", description: "keep running as a job" },
      notify: { type: "string", description: "text that wakes me, or off" },
      interactive: { type: "boolean", description: "type to it with BashInput" },
    },
    required: ["command"],
  },
  title: (a) => `Run command: ${str(a.command).slice(0, 300)}`,
  run: runOne,
};

async function runOne(a: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  {
    const command = str(a.command);
    if (!command.trim()) return `Error: empty command, nothing was run. Retry: ${example({ command: "ls -la" })}`;
    const names = await personShell();
    await ctx.sandbox?.free(ctx.signal);
    if (ctx.signal?.aborted) return INTERRUPTED;
    let where: ReturnType<typeof localBackend.prepare>;
    const keep = remembers && ctx.shell && (!ctx.backend || ctx.backend.id === "local") ? ctx.shell : undefined;
    const explicit = a.cwd !== undefined && a.cwd !== "";
    try {
      let start = ctx.cwd;
      if (explicit) { start = place(ctx, a.cwd); if (start !== ctx.cwd && !existsSync(start)) return `Error: the folder ${start} does not exist, so nothing was run. Retry without cwd: ${example({ command })}`; }
      else if (keep?.dir) { if (existsSync(keep.dir)) start = keep.dir; else keep.dir = undefined; }
      where = (ctx.backend ?? localBackend).prepare(command, start, ctx.cwd);
    } catch (e) { return `Error: ${e instanceof Error ? e.message : String(e)}`; }
    let launch: Launch = { confined: false };
    const hidden = remembers && (!ctx.backend || ctx.backend.id === "local");
    const own = hidden ? names?.before(command) ?? command : command;
    const script = (capture: boolean): string => (keep ? remembering(own, keep, capture) : own);
    let given = command;
    const argv = (capture: boolean): string[] => {
      given = script(capture);
      const plain = hidden ? [...where.argv.slice(0, -1), SCRIPT_RUNNER] : keep ? [...where.argv.slice(0, -1), given] : where.argv;
      if (!ctx.sandbox || ctx.unconfined || (ctx.backend && ctx.backend.id !== "local")) return plain;
      launch = ctx.sandbox.confine(plain, { root: ctx.cwd, cwd: where.cwd, detached: a.run_in_background === true });
      return launch.confined ? launch.argv : plain;
    };
    const look = (base: Readonly<Record<string, string | undefined>>): Record<string, string> => { const l = current(); return l.confined && l.look ? { NAVVIED_LOOK: l.look.dir, PATH: `${l.look.bin}${delimiter}${base.PATH ?? process.env.PATH ?? ""}` } : {}; };
    const scriptEnv = (): Record<string, string> | undefined => { const e: Record<string, string> = { ...(hidden ? { [SCRIPT_VAR]: given } : {}), ...look(ctx.env?.vars ?? process.env) }; return Object.keys(e).length ? e : undefined; };
    const current = (): Launch => launch;
    const hand = (): Hand | undefined => { const l = current(); return l.confined ? l : undefined; };
    const withLine = (text: string): string => { const l = current().line; return l ? `${text}\n${l}` : text; };
    if (a.interactive === true || a.run_in_background === true) ctx.jobs.forgetFinished();
    if (a.interactive === true) {
      if (ctx.backend && ctx.backend.id !== "local") return `Error: a program you type to runs on this computer only, and commands are set to run elsewhere. Retry without interactive: ${example({ command })}`;
      const job = ctx.jobs.start(argv(false), where.cwd, str(a.description) || command.slice(0, 80), scriptEnv(), true, undefined, hand(), command);
      ctx.report?.({ background: true });
      return withLine(`Started ${job.id}, a program you can type to. See its start with BashOutput (job_id "${job.id}", wait 2), type to it with BashInput, stop it with KillShell.`);
    }
    if (a.run_in_background === true) {
      const notify = str(a.notify).trim();
      const job = ctx.jobs.start(argv(false), where.cwd, str(a.description) || command.slice(0, 80), scriptEnv(), false, notify || undefined, hand());
      ctx.report?.({ background: true });
      const read = `BashOutput (job_id "${job.id}") reads what it prints, and KillShell stops it.`;
      const wake = !ctx.jobs.wakes ? `Read what it prints with BashOutput (job_id "${job.id}"), stop it with KillShell.` : notify === "off" ? `It will not wake you. ${read}` : `You are woken when it ends${notify ? ` or prints a line with "${notify.slice(0, 60)}"` : ""}: do the other work now, or answer what you already know and end your answer; do not wait for it. ${read}`;
      return withLine(`Started ${job.id} in the background. ${wake}`);
    }
    const seconds = Math.min(Math.max(1, num(a.timeout, SILENCE_SECONDS)), 600);
    const held = heldAtMost(seconds);
    let handedOn: string | undefined;
    const title = str(a.description) || command.slice(0, 80);
    const r = await run(argv(keep !== undefined && !explicit && !onlyLooks(command)), { cwd: where.cwd, signal: ctx.signal, idleMs: seconds * 1000, timeoutMs: held * 1000, ...(ctx.arrivals ? { overdue: ctx.arrivals.overdue } : {}), hand: hand(), onSpawn: (child) => { if (current().confined) child.once("exit", ctx.jobs.track(child.pid)); }, env: (ctx.env ?? ChildEnv.scrubbed()).with(scriptEnv()), ...(ctx.live ? { onChunk: ctx.live } : {}), onTimeout: (child, printed) => { handedOn = ctx.jobs.adopt(child, title, printed).id; return true; }, onLeft: (child, code, printed) => { handedOn = ctx.jobs.adoptLeft(child, code, title, printed).id; return true; } });
    const budget = outputBudget(ctx.window);
    const cleaned = cleanOutput(r.output);
    const full = cleaned.trimEnd();
    if (r.code === 0 && !r.adopted && !r.interrupted && !r.timedOut && full.length <= budget && !r.file && (!ctx.backend || ctx.backend.id === "local")) {
      for (const f of printedFiles(command, where.cwd)) { try { place(ctx, f); ctx.files?.saw(f, hashOf(readFileSync(f))); } catch {} }
    }
    ctx.report?.({ code: r.code, truncated: full.length > budget, timedOut: r.timedOut && !r.adopted, ...(r.adopted ? { background: true } : {}) });
    const saved = ctx.root ? undefined : r.file ?? (full.length > budget ? spill(full) : undefined);
    const body = clip(full, budget, 0.3) + (saved ? `\n[${r.fileCut ? "the first 64 MB of the output is" : "the whole output is"} saved in ${saved}: read the part you need with Read]` : "");
    if (r.interrupted) return `${body}\n${INTERRUPTED}`;
    if (r.adopted && handedOn && r.ranOut === "left") return withLine([body, r.code === 0 ? "" : `[exit ${r.code}]`, `[what the command started with & still runs as ${handedOn}: BashOutput job_id "${handedOn}" shows what it prints, KillShell stops it]`].filter(Boolean).join("\n"));
    if (r.adopted && handedOn) return withLine(`${body}${body ? "\n" : ""}[still running as ${handedOn} ${r.ranOut === "message" ? "in the background, because the person sent a message" : `after ${r.ranOut === "time" ? `${held}s` : `${seconds}s without output`}`}: ${ctx.jobs.wakes ? "you are woken when it ends. " : ""}BashOutput job_id "${handedOn}" shows what it prints next (until:"text" waits for a line), KillShell stops it]`);
    const ran = current();
    const denied = ran.confined && r.code !== 0 ? ran.denial(full, where.cwd) : undefined;
    if (denied) ctx.report?.({ denied });
    if (r.code === 0 || (r.code !== null && !r.timedOut && !denied)) noteCheck(ctx, command, r.code === 0);
    const said = r.code === 0 ? maskedNote(command, r.code, full) : `[${r.code === null && r.signal ? r.signal : `exit ${r.code}`}${exitNote(command, r.code, full, r.signal)}]`;
    const moved = keep && !explicit ? whereNow(keep, ctx.cwd) : "";
    const lines = [body, moved, said, current().line].filter(Boolean);
    return lines.length ? lines.join("\n") : PRINTED_NOTHING;
  }
}

function whereNow(state: ShellState, working: string): string {
  const end = endedIn(state);
  if (!end) return "";
  const top = realPath(working), now = realPath(end), before = realPath(state.dir ?? working);
  if (!inside(top, now)) return `[navvied: next commands still start in ${relative(top, before) || "the working folder"}, a cd outside the project lasts one command]`;
  if (now === before) return "";
  state.dir = now === top ? undefined : end;
  return `[navvied: next commands start in ${relative(top, now) || "the working folder"}]`;
}

const example = (args: Record<string, unknown>): string => JSON.stringify({ ...args, ...(typeof args.command === "string" && args.command.length > 80 ? { command: `${args.command.slice(0, 77)}...` } : {}) });

const unknownJob = (id: string, jobs: { list(): { id: string }[] }): string => {
  const all = jobs.list();
  return `Error: there is no job "${id}". ${all.length ? `Jobs: ${all.map((j) => j.id).join(", ")}. Retry: ${example({ job_id: all[all.length - 1]!.id })}` : `No command is running in the background. To start one: Bash ${example({ command: "npm run dev", run_in_background: true })}`}`;
};

const age = (ms: number): string => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : ms < 3_600_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 3_600_000)} h`);

function listJobs(jobs: Jobs): string {
  const all = jobs.list();
  if (!all.length) return "No command is running in the background.";
  return all.map((j) => `${j.id} ${j.status === "running" ? `running ${age(jobs.now() - j.startedAt)}` : `${j.status}${j.code !== null ? `, exit ${j.code}` : ""}`}: ${j.title}`).join("\n");
}

export const bashOutput: Tool = {
  name: "BashOutput",
  readOnly: true,
  givesWay: true,
  description: "What a background command printed since you last read it, and whether it still runs. You are woken when it ends: use wait (seconds, at most 120) only when the next step needs it now. Without job_id: the jobs.",
  parameters: { type: "object", properties: { job_id: { type: "string" }, wait: { type: "number", description: "seconds" }, until: { type: "string", description: "wait until this text has appeared" } } },
  offeredWhen: ({ jobs }) => jobs > 0,
  title: (a) => `Read output of ${str(a.job_id)}`,
  async run(a, ctx) {
    const id = str(a.job_id);
    if (!id) return listJobs(ctx.jobs);
    const wait = Math.min(Math.max(0, num(a.wait, 0)), 120);
    const until = str(a.until);
    if (wait > 0 || until) await ctx.jobs.waitFor(id, (wait || 30) * 1000, untilMessage(ctx), until || undefined);
    return printed(id, ctx, wait > 0 || !!until);
  },
};

const untilMessage = (ctx: ToolContext): AbortSignal => (ctx.arrivals ? AbortSignal.any([ctx.signal, ctx.arrivals.any]) : ctx.signal);

function printed(id: string, ctx: ToolContext, patient: boolean): string {
  const r = ctx.jobs.read(id, patient);
  if (!r) return unknownJob(id, ctx.jobs);
  const state = r.view.status === "running" ? `still running${r.ports.length ? `, listening on ${r.ports.join(", ")}` : ""}${r.use ? `, ${useNote(r.use)}` : ""}` : `${r.view.status}${r.view.code !== null ? `, exit ${r.view.code}` : ""}`;
  if (r.screen) return `${r.screen.text || "(the screen is empty)"}\n[${r.view.id}: ${state}; this is its screen, the cursor is at line ${r.screen.row}, column ${r.screen.column}]`;
  const body = clip(cleanOutput(r.output).trimEnd());
  const kept = r.file && !ctx.root ? `; ${r.fileCut ? "the newest part" : "the whole output"} is in ${r.file}: read the part you need with Read` : "";
  const dropped = r.skipped ? `[${r.skipped} earlier characters were dropped${kept}]\n` : "";
  const nudge = r.nudge ? `\n[Nothing new since your last two reads. ${r.wakes ? "You are woken when it ends or prints what you watch for, so do not ask again: do other work or finish your answer." : `It will not wake you. Wait instead of asking again: ${example({ job_id: r.view.id, wait: 60 })}`}]` : "";
  return `${dropped}${body || "(no new output)"}\n[${r.view.id}: ${state}]${nudge}`;
}

const BUSY_MS = 50;
const MEGABYTE = 1024 * 1024;

function useNote(use: NonNullable<JobRead["use"]>): string {
  const size = `${Math.round(use.memory / MEGABYTE)} MB, CPU ${(use.cpuMs / 1000).toFixed(1)} s`;
  return use.since === undefined ? size : use.since >= BUSY_MS ? `working (${size})` : `idle since you last looked (${size})`;
}

const REPLY_MS = 3000;
const MOST_ASKED = 300;

export const bashInput: Tool = {
  name: "BashInput",
  readOnly: false,
  description: "Type to a program started with Bash interactive:true and get what it prints. Enter follows text unless enter is false or keys are given; keys come after the text. end: as Ctrl-D. For a password use ask_person: the person types it, you never see it.",
  parameters: { type: "object", properties: { job_id: { type: "string" }, text: { type: "string" }, ask_person: { type: "string", description: "what to ask, such as Password for sudo" }, keys: { type: "array", items: { type: "string" }, description: "such as up, down, enter, esc, tab, ctrl+c" }, enter: { type: "boolean" }, end: { type: "boolean" } }, required: ["job_id"] },
  offeredWhen: ({ typable }) => (typable ?? 0) > 0,
  title: (a) => str(a.ask_person) ? `Ask you to type to ${str(a.job_id)}: ${str(a.ask_person).slice(0, 200)}` : `Type to ${str(a.job_id)}: ${[str(a.text), ...namedKeys(a.keys)].filter(Boolean).join(" ").slice(0, 200)}`,
  async run(a, ctx) {
    const id = str(a.job_id), text = str(a.text), keys = namedKeys(a.keys);
    if (!ctx.jobs.list().some((j) => j.id === id)) return unknownJob(id, ctx.jobs);
    const question = str(a.ask_person).trim();
    if (!question && !text && !keys.length && a.end !== true && a.enter !== true) return `Error: nothing to type was given. Retry: ${example({ job_id: id, text: "yes" })}`;
    if (!ctx.jobs.type(id, "")) return `Error: ${id} cannot be typed to: it ended, was taken back after a restart (its input is gone), or was not started with interactive:true. Start the program again: Bash ${example({ command: "<the program>", interactive: true })}`;
    if (question) {
      const program = ctx.jobs.list().find((j) => j.id === id)!, given = await ctx.askSecret?.(`${question.slice(0, MOST_ASKED)}\n${(program.command ?? program.title).slice(0, MOST_ASKED)}`, ctx.signal);
      if (!given || "why" in given) return given?.why ?? "Error: the person cannot be asked from here.";
      if (!ctx.jobs.type(id, `${given.typed}\r`)) return `The person typed it, but ${id} had ended by then. ${printed(id, ctx, true)}`;
      return reply(id, ctx);
    }
    const pressed = a.enter === true || (a.enter !== false && text && !keys.length) ? [...keys, "enter"] : keys;
    const wrong = pressed.find((key) => keyBytes(key) === undefined);
    if (wrong !== undefined) return `Error: there is no key ${JSON.stringify(wrong)}, so nothing was typed. Keys: ${KEY_NAMES}.`;
    if (text) ctx.jobs.typeText(id, text);
    ctx.jobs.press(id, pressed);
    if (a.end === true && !ctx.jobs.endInput(id)) return `Error: the input of ${id} could not be ended.`;
    return reply(id, ctx);
  },
};

async function reply(id: string, ctx: ToolContext): Promise<string> {
  await ctx.jobs.waitFor(id, REPLY_MS, untilMessage(ctx));
  await ctx.jobs.settled(id, REPLY_MS, untilMessage(ctx));
  return printed(id, ctx, true);
}

const namedKeys = (given: unknown): string[] => (Array.isArray(given) ? given : typeof given === "string" ? given.split(/[\s,]+/) : []).filter((key): key is string => typeof key === "string" && key !== "");

export const killShell: Tool = {
  name: "KillShell",
  readOnly: false,
  description: "Stop a background command and everything it started. It is asked to quit first and forced after a few seconds.",
  parameters: { type: "object", properties: { job_id: { type: "string" } }, required: ["job_id"] },
  offeredWhen: ({ jobs }) => jobs > 0,
  title: (a) => `Stop ${str(a.job_id)}`,
  async run(a, ctx) {
    const id = str(a.job_id), before = ctx.jobs.list().find((j) => j.id === id)?.status, v = ctx.jobs.stop(id, true);
    if (!v && ctx.stopWork?.(id)) return `${id} is stopping.`;
    return v ? `${v.id} is ${before === "running" ? "stopping" : v.status}.` : unknownJob(id, ctx.jobs);
  },
};

function noteCheck(ctx: ToolContext, command: string, passed: boolean): void {
  if (passed || !ctx.checks) return;
  ctx.keep?.(PASSED_CHECKS, () => new PassedChecks()).failed(command, ctx.checks);
  const run = checkRun(command, ctx.checks);
  if (ctx.memory && run?.alone) staleByCommand(ctx.memory, run.check);
}
