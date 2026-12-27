import { type CheckStart, checkCommand, checkFilesUnchanged, checkRun, squeezed } from "./declared-checks.ts";
import { onlyLooks } from "./risk.ts";
import { shellView } from "./shell-scan.ts";
import { FILE_WRITERS } from "./tools/changed.ts";

export interface Proven { command: string; after: "failing" | "changes" }

export const PASSED_CHECKS = "passed-checks";
export const END_CHECKS_MS = 120_000;
const SAID_AS = /^(ran|passed|command):\s*/i;
const LEADING_MOVES = /^(?:\s*cd\s+[^;&|]+?\s*&&)+\s*/;
const changesTheTree = (command: string, start: CheckStart): boolean => {
  const run = checkRun(command, start);
  return !run?.alone && !onlyLooks((run ? run.before : command).replace(LEADING_MOVES, ""));
};

const startsWith = (words: readonly string[], head: readonly string[]): boolean => head.length > 0 && head.every((w, i) => words[i] === w);
const runs = (command: string, check: string): boolean => {
  const steps = shellView(command).cmds.map((c) => c.words), wanted = shellView(check).cmds.map((c) => c.words);
  return steps.some((_, at) => wanted.every((head, i) => steps[at + i] !== undefined && startsWith(steps[at + i]!, head)));
};

export class PassedChecks {
  readonly #mentioned = new Set<string>();
  readonly #failedThisTurn = new Set<string>();
  readonly #verified: string[] = [];
  #proven: Proven | undefined;
  #changedThisTurn = false;
  #ran = false;
  #lessonProposed = false;
  #since = Date.now();

  noteCall(tool: string, args: Record<string, unknown>, start: CheckStart): void {
    const command = tool === "Bash" && typeof args.command === "string" ? args.command : undefined;
    if (command) for (const check of start.commands) if (runs(command, check)) this.#mentioned.add(check);
    if (FILE_WRITERS.has(tool) || (command !== undefined && changesTheTree(command, start))) this.#changedThisTurn = true;
  }

  failed(command: string, start: CheckStart): void {
    const run = checkRun(command, start);
    if (run?.alone) this.#failedThisTurn.add(run.check);
  }

  async atTheEnd(start: CheckStart, madeHere: (file: string) => boolean, run: (check: string, budgetMs: number) => Promise<boolean>, now: () => number = Date.now): Promise<string | undefined> {
    if (this.#ran || !this.#changedThisTurn || !this.#mentioned.size) return undefined;
    this.#ran = true;
    const ends = now() + END_CHECKS_MS, runs = new Set<string>();
    for (const check of this.#mentioned) {
      const same = start.runs?.[check] ?? check, left = ends - now();
      if (runs.has(same) || left <= 0) continue;
      runs.add(same);
      if (!(await run(check, left)) || !checkFilesUnchanged(start, madeHere)) continue;
      this.#verified.push(check);
      this.#proven ??= { command: check, after: this.#failedThisTurn.has(check) ? "failing" : "changes" };
    }
    return this.proves("", start, madeHere);
  }

  proves(evidence: string, start: CheckStart | undefined, madeHere?: (file: string) => boolean): string | undefined {
    if (!start || !this.#verified.length || !checkFilesUnchanged(start, madeHere)) return undefined;
    const said = squeezed(evidence).replace(SAID_AS, ""), named = checkRun(said, start)?.check ?? checkCommand(said);
    return this.#verified.includes(named) ? named : this.#verified[0];
  }

  lessonProposed(): void { this.#lessonProposed = true; }

  get hasLesson(): boolean { return this.#lessonProposed; }

  get since(): number { return this.#since; }

  newTurn(): void {
    this.#mentioned.clear(); this.#failedThisTurn.clear(); this.#verified.length = 0;
    this.#proven = undefined; this.#changedThisTurn = false; this.#ran = false; this.#lessonProposed = false; this.#since = Date.now();
  }

  takeProven(): Proven | undefined { const proven = this.#proven; this.#proven = undefined; return proven; }

  close(): void { this.#verified.length = 0; }
}
