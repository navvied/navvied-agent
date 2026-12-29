import { data as noteText } from "../../../protocol/test/support/ci-annotate.ts";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../../src/main.ts";
import { loadTasks, runTask, startMeter, startMock, type Behaviour, type Meter, type Mock, type Task } from "../../src/index.ts";
import { HOOK_MS, hook, removeTree } from "../../../protocol/test/support/cleanup.ts";
import { NOT_SMALL_CHARS, NOT_SMALL_TOOLS, PATH_ROOM } from "./weights.ts";


const TASKS = join(import.meta.dir, "../../tasks");
const CLI = join(import.meta.dir, "../../../cli/src/main.ts");
const home = mkdtempSync(join(tmpdir(), "navvied-bench-home-"));
// The build of the terminal task is short here; a real run leaves it as it is.
process.env.BUILD_SECONDS = "2";
const tasks = loadTasks(TASKS);
const MOST_NOTE = 3_600;
const ORACLE_TASK_MS = 60_000;
const canRunItsStandInPrograms = (task: Task): boolean => process.platform !== "win32" || !task.media?.some((kind) => kind !== "vision");
let behaviour: Behaviour = "oracle";
let mock: Mock, meter: Meter;
beforeAll(() => { mock = startMock(tasks, () => behaviour); meter = startMeter(mock.url); });
afterAll(hook("bench removes what it made", async () => { meter.stop(); mock.stop(); await removeTree(home); }), HOOK_MS);

const world = { HOME: home, XDG_STATE_HOME: home, XDG_CONFIG_HOME: home, NAVVIED_MODEL: "scripted", NAVVIED_WINDOW: "100000", NAVVIED_RETRIES: "0" };
const run = (task: Task, how: Behaviour, env: Record<string, string> = world) => { behaviour = how; mock.requests.length = 0; return runTask(task, { command: ["bun", CLI], label: `mock:${how}`, env, meter, agentEnv: (base) => ({ NAVVIED_BASE_URL: base }) }); };
export const everyTaskIsSolved = (part: number, of: number): void => describe(`every task can be solved by an agent run, not only by the validator (part ${part} of ${of})`, () => {
  const cli = (...args: string[]) => Bun.spawn(["bun", CLI, ...args], { env: { ...process.env, ...world }, stdout: "ignore", stderr: "pipe" });
  beforeAll(async () => { const engine = cli("engine", "reach"); expect(await engine.exited, await new Response(engine.stderr).text()).toBe(0); }, ORACLE_TASK_MS);
  afterAll(hook("the shared engine of the oracle runs is stopped", async () => { await cli("engine", "stop").exited; }), HOOK_MS);
  for (const task of tasks.filter(canRunItsStandInPrograms).filter((_, i) => i % of === part - 1)) {
    test(`the scripted model that does what the reference solution does solves ${task.id}, through the real program`, async () => {
      const r = await run(task, "oracle");
      if (!r.passed || r.reason !== "solved") throw new Error(noteText([r.reason, r.error, ...(r.why?.printed ?? []), r.why?.check].filter(Boolean).join("\n").slice(0, MOST_NOTE)));
      expect(r.prompt!.systemChars + r.prompt!.contextChars + r.prompt!.toolChars).toBeLessThanOrEqual(NOT_SMALL_CHARS + PATH_ROOM);
      expect(r.prompt!.tools).toBeLessThanOrEqual(NOT_SMALL_TOOLS);
    }, ORACLE_TASK_MS);
  }
});
