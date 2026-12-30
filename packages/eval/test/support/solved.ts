import { data as noteText } from "../../../protocol/test/support/ci-annotate.ts";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadTasks, runTask, startMeter, startMock, type Meter, type Mock, type Task } from "../../src/index.ts";
import { HOOK_MS, hook, removeTree } from "../../../protocol/test/support/cleanup.ts";
import { NOT_SMALL_CHARS, NOT_SMALL_TOOLS, NAMES_ROOM } from "./weights.ts";


const TASKS = join(import.meta.dir, "../../tasks");
const CLI = join(import.meta.dir, "../../../cli/src/main.ts");
// The build of the terminal task is short here; a real run leaves it as it is.
process.env.BUILD_SECONDS = "2";
const tasks = loadTasks(TASKS);
const MOST_NOTE = 3_600;
const ORACLE_TASK_MS = 60_000;
const canRunItsStandInPrograms = (task: Task): boolean => process.platform !== "win32" || !task.media?.some((kind) => kind !== "vision");

export const everyTaskIsSolved = (part: number, of: number): void => describe(`every task can be solved by an agent run, not only by the validator (part ${part} of ${of})`, () => {
  const home = mkdtempSync(join(tmpdir(), "navvied-bench-home-"));
  const world = { HOME: home, XDG_STATE_HOME: home, XDG_CONFIG_HOME: home, NAVVIED_MODEL: "scripted", NAVVIED_WINDOW: "100000", NAVVIED_RETRIES: "0" };
  const cli = (...args: string[]) => Bun.spawn(["bun", CLI, ...args], { env: { ...process.env, ...world }, stdout: "ignore", stderr: "pipe" });
  let mock: Mock, meter: Meter;
  const run = (task: Task) => { mock.requests.length = 0; return runTask(task, { command: ["bun", CLI], label: "mock:oracle", env: world, meter, agentEnv: (base) => ({ NAVVIED_BASE_URL: base }) }); };
  beforeAll(async () => {
    mock = startMock(tasks);
    meter = startMeter(mock.url);
    const engine = cli("engine", "reach");
    expect(await engine.exited, await new Response(engine.stderr).text()).toBe(0);
  }, ORACLE_TASK_MS);
  afterAll(hook("the engine and the model of the oracle runs are stopped, and what they made is removed", async () => { await cli("engine", "stop").exited; meter.stop(); mock.stop(); await removeTree(home); }), HOOK_MS);
  for (const task of tasks.filter(canRunItsStandInPrograms).filter((_, i) => i % of === part - 1)) {
    test(`the scripted model that does what the reference solution does solves ${task.id}, through the real program`, async () => {
      const r = await run(task);
      if (!r.passed || r.reason !== "solved") throw new Error(noteText([r.reason, r.error, ...(r.why?.printed ?? []), r.why?.check].filter(Boolean).join("\n").slice(0, MOST_NOTE)));
      expect(r.prompt!.systemChars + r.prompt!.contextChars + r.prompt!.toolChars).toBeLessThanOrEqual(NOT_SMALL_CHARS + NAMES_ROOM);
      expect(r.prompt!.tools).toBeLessThanOrEqual(NOT_SMALL_TOOLS);
    }, ORACLE_TASK_MS);
  }
});
