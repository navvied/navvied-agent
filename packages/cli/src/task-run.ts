import { NotSaved, scanPrompt, writeAtomically } from "@navvied/engine";
import type { EngineEvent } from "@navvied/protocol";
import { join } from "node:path";
import type { Options } from "./args.ts";
import { createEngine, type EngineExtras } from "./create.ts";
import { ensureHostedModels } from "./hosted-refresh.ts";
import type { IO } from "./io.ts";
import type { Finished } from "./schedule-run.ts";
import type { Job } from "./schedules.ts";
import { FinalAnswer, answerWithNobodyThere } from "./unattended.ts";
import { EXIT } from "./commands/run.ts";

const LONGEST_MS = 30 * 60_000;
const MOST_TEXT = 40_000;

export interface TaskHost {
  io: IO;
  launch: Pick<Options, "config" | "sandboxed">;
  where: string;
  extras: Omit<EngineExtras, "bornOf" | "lookOnly" | "attended">;
  now?: () => number;
  longestMs?: number;
}

interface Outcome { code: number | null; text: string; cancelled?: true }

export async function runTask(job: Job, signal: AbortSignal, host: TaskHost): Promise<Finished> {
  const outcome = await converse(job, signal, host);
  const text = outcome.text.trim();
  const file = join(host.where, job.id, `${new Date((host.now ?? Date.now)()).toISOString().replace(/[:.]/g, "-")}.txt`);
  return { job, ...outcome, text, ...kept(file, `${job.prompt}\n\n--- exit ${outcome.code}\n${text}\n`) };
}

async function converse(job: Job, signal: AbortSignal, host: TaskHost): Promise<Outcome> {
  const found = scanPrompt(job.prompt);
  if (found.length) return { code: null, text: `Not started: the prompt has ${found.join(" and ")}.` };
  const chat = job.kind === "chat";
  const options: Options = { ...host.launch, json: false, thinking: false, yes: !chat && job.mode === "auto", ...(chat ? { kind: "chat" as const } : { cwd: job.cwd }) };
  const answer = new FinalAnswer();
  const said: string[] = [];
  let stop = "end_turn", failed = false;
  let created: ReturnType<typeof createEngine> | undefined;
  const emit = (e: EngineEvent): void => {
    answer.take(e);
    if (e.ev === "error") { failed = true; said.push(`error: ${e.msg}`); }
    if (e.ev === "notice") said.push(e.msg);
    if (e.ev === "done") stop = e.stop;
    if (created?.ok) answerWithNobodyThere(created.value.engine, e, { yes: options.yes, answers: [] });
  };
  await ensureHostedModels(host.io, options);
  created = createEngine(options, host.io, emit, { ...host.extras, lookOnly: true, attended: () => false, ...(job.origins?.length ? { bornOf: job.origins } : {}) });
  if (!created.ok) return { code: EXIT.usage, text: `error: ${created.error}` };
  const { engine, dispose } = created.value;
  const stopped: string[] = [];
  const halt = (why: string): void => { stopped.push(why); engine.handle({ cmd: "cancel" }); };
  const cancel = (): void => halt("[stopped: it was cancelled]");
  const timer = setTimeout(() => halt("[stopped: it took longer than 30 minutes]"), host.longestMs ?? LONGEST_MS);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    if (signal.aborted) cancel();
    else {
      engine.handle({ cmd: "prompt", text: job.prompt, qid: crypto.randomUUID(), mode: chat ? "auto" : job.mode });
      await engine.idle();
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    dispose();
  }
  const text = [...said, answer.text.trim(), ...stopped].filter(Boolean).join("\n").slice(0, MOST_TEXT);
  if (signal.aborted || stop === "cancelled") return { code: null, text, cancelled: true };
  if (stopped.length) return { code: null, text };
  return { code: failed || stop === "error" ? EXIT.failed : EXIT.ok, text };
}

function kept(file: string, output: string): { file: string; notKept?: NotSaved } {
  try {
    writeAtomically(file, output, { durable: false });
    return { file };
  } catch (error) {
    if (!(error instanceof NotSaved)) throw error;
    return { file: "", notKept: error };
  }
}
