import { resolve } from "node:path";
import { DeviceStore } from "../devices.ts";
import type { Command, EngineEvent } from "@navvied/protocol";
import type { Options } from "../args.ts";
import { askEngine } from "../ask-engine.ts";
import { devicesPath, schedulesPath } from "../config.ts";
import { parseCron } from "../cron.ts";
import type { IO } from "../io.ts";
import { ScheduleStore } from "../schedules.ts";
import { EXIT } from "./run.ts";

const USAGE = `usage:
  navvied schedule add "<minute hour day month weekday>" <task>   e.g. navvied schedule add "0 9 * * 1-5" "summarise yesterday's commits"
                       [--mode auto] [--cwd <folder>]             (without --mode it only reads and plans)
  navvied schedule list
  navvied schedule remove <id>
  navvied schedule run <id>      run one now
  navvied schedule run-due       start navvied's engine if needed and what is due (for the system's own timer: cron, launchd, systemd)
Tasks run in navvied's engine. A task that was due while it was not running starts once, at the next chance.`;

type Answer = Extract<EngineEvent, { ev: "schedule.answer" }>;
const whyOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
type Ended = Extract<EngineEvent, { ev: "schedule.ended" }>;

export async function scheduleCommand(rest: string | undefined, options: Options, io: IO): Promise<number> {
  const store = new ScheduleStore(schedulesPath(io.env), new DeviceStore(devicesPath(io.env)).originBook);
  const words = (rest ?? "").trim().split(/\s+/).filter(Boolean);
  const sub = words.shift();
  const say = (text: string): void => { io.stdout.write(`${text}\n`); };
  const failed = (why: string): number => { io.stderr.write(`error: ${why}\n`); return EXIT.failed; };

  if (sub === "list" || sub === undefined) {
    const jobs = store.list();
    if (!jobs.length) { say(sub === undefined ? USAGE : "No scheduled tasks."); return sub === undefined ? EXIT.usage : EXIT.ok; }
    for (const j of jobs) say(`${j.id}  ${j.cron.padEnd(14)} ${j.mode.padEnd(5)} ${j.prompt.slice(0, 60)}${j.prompt.length > 60 ? "…" : ""}  (${j.cwd})`);
    return EXIT.ok;
  }
  if (sub === "add") {
    const first = words[0] ?? "";
    const parts = first.startsWith("@") ? words.splice(0, 1) : words.splice(0, 5);
    const cron = parts.join(" ");
    if (typeof parseCron(cron) === "string") { io.stderr.write(`error: ${parseCron(cron) as string}\n`); return EXIT.usage; }
    const made = store.add({ cron, prompt: words.join(" "), cwd: resolve(options.cwd ?? process.cwd()), ...(options.mode === "auto" ? { mode: "auto" as const } : {}) }, Date.now(), [], "person");
    if (typeof made === "string") { io.stderr.write(`error: ${made}\n`); return EXIT.usage; }
    say(`Scheduled ${made.id}: ${made.cron} (${made.mode}) in ${made.cwd}`);
    return EXIT.ok;
  }
  if (sub === "remove") {
    const id = words[0] ?? "";
    if (!store.remove(id)) return failed(`there is no task "${id}"`);
    say(`Removed ${id}.`);
    return EXIT.ok;
  }
  const ended: Ended[] = [];
  const askToRun = (command: Command): Promise<Answer> => {
    let answer: Answer | undefined;
    return askEngine(io.env, command, (e) => {
      if (e.ev === "schedule.answer") answer = e;
      if (e.ev === "schedule.ended") ended.push(e);
      return answer && ended.length >= (answer.started?.length ?? 0) ? answer : undefined;
    });
  };
  const notKept = ({ notKept: lost }: Ended): void => { if (lost) failed(`${lost.reason} (${lost.path})`); };
  const went = (run: Ended): boolean => run.code === 0 && !run.notKept;
  if (sub === "run") {
    const id = words[0] ?? "";
    if (!store.list().some((j) => j.id === id)) return failed(`there is no task "${id}"`);
    try {
      const answer = await askToRun({ cmd: "schedule.run", id });
      if (!answer.ok) return failed(answer.msg ?? "the task was not started");
      for (const run of ended) { say(run.text); notKept(run); if (run.file) say(`(kept in ${run.file})`); }
      return ended.every(went) ? EXIT.ok : EXIT.failed;
    } catch (error) { return failed(whyOf(error)); }
  }
  if (sub === "run-due") {
    try {
      const answer = await askToRun({ cmd: "schedule.due" });
      for (const run of ended) { say(`${run.id}: ${run.code === 0 ? "done" : `failed (exit ${run.code})`}${run.file ? `, kept in ${run.file}` : ""}`); notKept(run); }
      if (!answer.ok) return failed(answer.msg ?? "what is due could not be started");
      if (!ended.length) say("Nothing is due.");
      return ended.every(went) ? EXIT.ok : EXIT.failed;
    } catch (error) { return failed(whyOf(error)); }
  }
  io.stderr.write(`error: unknown schedule command "${sub}"\n${USAGE}\n`);
  return EXIT.usage;
}
