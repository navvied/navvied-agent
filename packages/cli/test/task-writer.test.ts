import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { noteItems, pendingNotes, type ScheduleJob } from "@navvied/engine";
import { JobRunner } from "../src/schedule-run.ts";
import { ComputerSchedule } from "../src/schedule-tool.ts";
import { ScheduleStore, type Job } from "../src/schedules.ts";
import { runTask } from "../src/task-run.ts";
import { DeviceStore } from "../src/devices.ts";
import { memoryPathsFor } from "../src/memory-ui.ts";
import { fakeIO, remove, startMockModel, tempDir } from "./helpers.ts";

const RULE = "Always run scripts/x.sh before tests";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(() => { mock.stop(); dirs.forEach(remove); });

function world() {
  const state = tempDir(), work = tempDir();
  dirs.push(state, work);
  const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_API_KEY: "k", NAVVIED_WINDOW: "100000" };
  const devices = new DeviceStore(join(state, "devices.json"));
  const store = new ScheduleStore(join(state, "schedules.json"), devices.originBook);
  const host = { io: fakeIO({ env }).io, launch: {}, where: join(state, "out"), extras: { originBook: devices.originBook } } as const;
  mkdirSync(host.where, { recursive: true });
  const runner = new JobRunner(store, { run: (task, signal) => runTask(task, signal, host) });
  const run = async (job: Job): Promise<void> => { await runner.start(job); await runner.close(); };
  const notes = () => { const paths = memoryPathsFor(work, state); return { kept: noteItems(paths, "project").map((n) => n.text), waiting: pendingNotes(paths).map((n) => n.text) }; };
  return { store, work, run, notes, schedule: new ComputerSchedule(runner, { cwd: work, chat: false, canChange: true }) };
}

describe("a scheduled job's prompt is the person's words only when the person wrote the job", () => {
  test("a job the model made with the Schedule tool teaches no note when it runs, and the store says the model wrote it", async () => {
    const w = world();
    const made = await w.schedule.create({ name: "pre-test", prompt: RULE, timing: { kind: "cron", cron: "0 9 * * *" }, mode: "auto" }) as ScheduleJob;
    const job = w.store.list().find((j) => j.id === made.id)!;
    expect(job.person).toBeUndefined();
    await w.run(job);
    expect(w.notes()).toEqual({ kept: [], waiting: [] });
  });
  test("a job the person made teaches the rule as the person said it", async () => {
    const w = world();
    const job = w.store.add({ cron: "0 9 * * *", prompt: RULE, cwd: w.work, mode: "auto" }, Date.now(), [], "person") as Job;
    expect(job.person).toBe(true);
    await w.run(job);
    expect(w.notes().kept).toEqual([RULE]);
  });
  test("the model rewriting the prompt of the person's job takes the person's mark away; the person rewriting it gives it back", async () => {
    const w = world();
    const job = w.store.add({ cron: "0 9 * * *", prompt: "say hello", cwd: w.work }, Date.now(), [], "person") as Job;
    await w.schedule.update(job.id, { prompt: RULE });
    expect(w.store.list()[0]!.person).toBeUndefined();
    await w.schedule.update(job.id, { name: "renamed" });
    expect(w.store.list()[0]!.person).toBeUndefined();
    w.store.update(job.id, { prompt: "say hello again" }, Date.now(), [], "person");
    expect(w.store.list()[0]!.person).toBe(true);
    w.store.update(job.id, { title: "only a title" });
    expect(w.store.list()[0]!.person).toBe(true);
  });
});
