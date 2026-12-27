import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { COMPARE_REPEATS, type Revision } from "../../engine/src/change-compare.ts";
import { selfArgv } from "../../cli/src/create.ts";
import { MODEL_USAGE, openBench, sourceOf } from "./bench.ts";
import { scriptedModel } from "./mock.ts";
import { examplesOf, materialize } from "./builtin.ts";
import { compareOn, versionAt } from "./revision.ts";
import { loadTasks } from "./task.ts";
import { CLI, TASKS, option } from "./world.ts";

const USAGE = `navvied-eval compare — is a changed skill or lesson better than the old one?

  navvied-eval compare --kind skill|lesson --name <name> [--old <folder or file>] --new <folder or file> [--project <folder>] [--tasks a,b]
        --upstream-model <id> [--upstream-window <tokens>] [--repeat ${COMPARE_REPEATS}] [--tasks-dir <folder>] [--out verdict.json]
        ${MODEL_USAGE}
  The tasks that exercise the change (a skill's examples, a lesson's proof command in a copy of --project), or --tasks, run with each version,
  each --repeat times. The new one is kept only when it solves more, or as many with fewer steps, or as many steps with fewer tokens.
  The verdict, with the numbers, is written beside the new version.
`;

const WINDOW_DEFAULT = 100_000;

export async function compareCommand(args: string[]): Promise<number> {
  const one = (name: string): string | undefined => option(args, name)[0];
  const kind = one("kind"), name = one("name"), fresh = one("new"), wanted = option(args, "tasks").flatMap((s) => s.split(",")).filter(Boolean);
  if ((kind !== "skill" && kind !== "lesson") || !name || !/^[^/\\]+$/.test(name) || name.startsWith(".") && kind === "skill" || !fresh) { process.stderr.write(USAGE); return 2; }
  const source = sourceOf(args);
  if (typeof source === "string") { process.stderr.write(`${source}\n`); return 2; }
  const model = one("upstream-model") ?? (source.mock ? "scripted" : undefined);
  if (!model) { process.stderr.write("error: give --upstream-model\n"); return 2; }
  let bench;
  const own = mkdtempSync(join(tmpdir(), "navvied-compare-tasks-"));
  try {
    const project = one("project");
    const revision: Revision = { kind, name, before: versionAt(one("old"), kind), after: versionAt(fresh, kind), ...(project ? { project: resolve(project) } : {}) };
    const tasks = wanted.length ? loadTasks(one("tasks-dir") ?? TASKS, wanted) : materialize(examplesOf(revision), own, selfArgv(process.execPath, CLI));
    bench = openBench(source, scriptedModel(source, tasks));
    const window = Number(one("upstream-window")) || WINDOW_DEFAULT;
    const comparison = await compareOn(bench, revision, tasks, { model, window }, Math.max(1, Number(one("repeat")) || COMPARE_REPEATS), (line) => process.stderr.write(`${line}\n`));
    const out = resolve(one("out") ?? `${fresh.replace(/[/\\]+$/, "")}.comparison.json`);
    writeFileSync(out, `${JSON.stringify(comparison, null, 2)}\n`);
    process.stdout.write(`keep the ${comparison.keep} version: ${comparison.why}\n`);
    return 0;
  } catch (e) {
    process.stderr.write(`error: ${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  } finally { bench?.close(); rmSync(own, { recursive: true, force: true }); }
}
