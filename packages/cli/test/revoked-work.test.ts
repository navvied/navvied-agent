import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { TestDevices } from "../../engine/test/test-devices.ts";
import { createHub, type Hub } from "../src/commands/hub.ts";
import { JobRunner, type Finished, type RunTask } from "../src/schedule-run.ts";
import { OriginBook, NotSaved } from "@navvied/engine";
import { OriginWork } from "../../engine/src/origins.ts";
import { fakeIO, remove, startMockModel, tempDir, until } from "./helpers.ts";
import { join } from "node:path";
import { cleanupAll, prompt, rig } from "../../engine/test/helpers.ts";
import { ComputerSchedule } from "../src/schedule-tool.ts";
import { ScheduleStore, dueAt, type Job } from "../src/schedules.ts";
import { EXIT } from "../src/commands/run.ts";
import { runTask } from "../src/task-run.ts";
import { DeviceStore } from "../src/devices.ts";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
const hubs: Hub[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(async () => { for (const hub of hubs) await hub.stop(); await cleanupAll(); mock.stop(); dirs.forEach(remove); });

function world(failing?: RunTask, report?: (line: string) => void) {
  const state = tempDir(), work = tempDir();
  dirs.push(state, work);
  const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_API_KEY: "k", NAVVIED_WINDOW: "100000" };
  const runs: AbortSignal[] = [];
  const runner: RunTask = async (job, signal) => { runs.push(signal); return new Promise<Finished>((done) => signal.addEventListener("abort", () => done({ job, code: null, text: "", file: "", cancelled: true }), { once: true })); };
  const io = fakeIO({ env }).io;
  const devices = new DeviceStore(join(state, "devices.json"));
  const hub = createHub({ json: false, yes: false, thinking: false, cwd: work }, report ? { ...io, stderr: { write: report } } as never : io, { runner: failing ?? runner, watch: false, devices });
  hubs.push(hub);
  const heard: { ev: string; items?: { id: string; off?: string; enabled?: boolean }[]; qid?: string }[] = [];
  const device = (revoked = false) => {
    if (!revoked) devices.add({ id: "phone", kind: "site", label: "phone", createdAt: 1 });
    const window = hub.attach({ send: (line) => { heard.push(JSON.parse(String(line))); }, grant: devices.grant("phone") }, 0);
    return { send: (command: object) => window.command(JSON.stringify(command)), revoke: () => { devices.remove("phone"); } };
  };
  return { hub, heard, runs, device, list: join(state, "devices.json") };
}

describe("a task whose run could not be saved", () => {
  test("is not left as already running: the next start tries again", () => {
    let tries = 0;
    const store = { markRun: () => { tries++; throw new NotSaved("/x/schedules.json", "refused"); } };
    const runner = new JobRunner(store as never, { run: async (job) => ({ job, code: 0, text: "", file: "" }) });
    for (const _ of [1, 2]) expect(() => runner.start({ id: "j1" } as never)).toThrow("was not saved");
    expect([tries, runner.running("j1")]).toEqual([2, false]);
  });
});

describe("what is remembered of background helpers", () => {
  test("is forgotten when the helper ends, so it does not grow with every helper", () => {
    const work = new OriginWork(new TestDevices().book, () => undefined);
    work.atWorkOn(["phone"]);
    work.helperStarted("helper1");
    expect(work.helperEnded("helper1")).toEqual(["phone"]);
    expect(work.helperEnded("helper1")).toEqual([]);
  });
});

describe("a device that is no longer allowed", () => {
  test("a task its turn started through the Schedule tool is stopped when it is removed", async () => {
    const state = tempDir();
    dirs.push(state);
    const file = join(state, "schedules.json");
    const allowed = new TestDevices();
    const store = new ScheduleStore(file, allowed.book);
    const job = store.add({ cron: "0 9 * * *", prompt: "summarise", cwd: state }) as { id: string };
    const runs: AbortSignal[] = [];
    const run: RunTask = async (task, signal) => { runs.push(signal); return new Promise<Finished>((done) => signal.addEventListener("abort", () => done({ job: task, code: null, text: "", file: "", cancelled: true }), { once: true })); };
    const runner = new JobRunner(store, { run });
    const engine = rig((req) => (req.messages.at(-1)?.role === "tool" ? { text: "started" } : { calls: [{ name: "Schedule", args: { action: "run", id: job.id } }] }), { schedule: new ComputerSchedule(runner, { cwd: state, chat: false, canChange: true }), mode: "bypass", originBook: allowed.book } as never);
    engine.engine.handle(prompt("run it now", { qid: "a", mode: "bypass" }), "phone");
    await engine.engine.idle();
    expect(runs.map((signal) => signal.aborted)).toEqual([false]);
    allowed.remove("phone");
    expect(runs[0]!.aborted).toBe(true);
  });

  test("a task it started by hand is stopped when it is removed, and the task itself stays", async () => {
    const w = world();
    const phone = w.device();
    phone.send({ cmd: "schedule.add", cron: "0 9 * * *", prompt: "summarise" });
    await until(() => w.heard.some((e) => e.ev === "schedules" && e.items!.length === 1));
    const id = w.heard.filter((e) => e.ev === "schedules").at(-1)!.items![0]!.id;
    phone.send({ cmd: "schedule.run", id });
    await until(() => w.runs.length === 1);
    phone.revoke();
    expect(w.runs[0]!.aborted).toBe(true);
    const before = w.heard.filter((e) => e.ev === "schedules").length;
    w.hub.command(JSON.stringify({ cmd: "schedules" }), () => undefined);
    await until(() => w.heard.filter((e) => e.ev === "schedules").length > before);
    expect(w.heard.filter((e) => e.ev === "schedules").at(-1)!.items!.map((j) => j.id)).toEqual([id]);
  });

  test("a command that fails unexpectedly is answered in a few plain words, with the detail kept for the person at this computer", async () => {
    const reported: string[] = [];
    const w = world(() => { throw new Error("DETAIL-ONLY-FOR-THE-OWNER /somewhere/private"); }, (line) => { reported.push(line); });
    const phone = w.device();
    phone.send({ cmd: "schedule.add", cron: "0 9 * * *", prompt: "x" });
    await until(() => w.heard.some((e) => e.ev === "schedules" && e.items!.length === 1));
    expect(() => phone.send({ cmd: "schedule.run", id: w.heard.filter((e) => e.ev === "schedules").at(-1)!.items![0]!.id })).not.toThrow();
    await until(() => w.heard.some((e) => e.ev === "error"));
    expect(JSON.stringify(w.heard.filter((e) => e.ev === "error"))).not.toContain("DETAIL-ONLY");
    expect(reported.join("")).toContain("DETAIL-ONLY-FOR-THE-OWNER");
  });

  test("every window is told a task it made is off, and why, the moment another program removes it", async () => {
    const w = world();
    const phone = w.device();
    phone.send({ cmd: "schedule.add", cron: "0 9 * * *", prompt: "planted" });
    await until(() => w.heard.some((e) => e.ev === "schedules" && e.items!.length === 1));
    new DeviceStore(w.list).remove("phone");
    await until(() => w.heard.some((e) => e.ev === "schedules" && e.items!.some((item) => item.off === "device-removed" && item.enabled === false)));
  });

  test("nothing it sends once it is gone reaches any engine, whichever kind answers", () => {
    const w = world();
    const gone = w.device(true);
    gone.send({ cmd: "prompt", text: "from a removed device", qid: "late" });
    gone.send({ cmd: "schedule.add", cron: "0 9 * * *", prompt: "planted" });
    expect(w.heard.some((e) => e.qid === "late" || e.ev === "schedules")).toBe(false);
  });
});

describe("a task whose origin was saved earlier", () => {
  test("run by the person, it is stopped when another program removes the device, though that device never spoke to this one", async () => {
    const state = tempDir();
    dirs.push(state);
    const path = join(state, "devices.json"), here = new DeviceStore(path);
    here.add({ id: "phone", kind: "site", label: "phone", createdAt: 1 });
    const store = new ScheduleStore(join(state, "schedules.json"), here.originBook);
    const job = store.add({ cron: "0 9 * * *", prompt: "saved by the phone", cwd: state }, Date.now(), ["phone"]) as Job;
    const runs: { signal: AbortSignal; origins: readonly string[] | undefined }[] = [];
    const run: RunTask = async (task, signal) => { runs.push({ signal, origins: task.origins }); return new Promise<Finished>((done) => signal.addEventListener("abort", () => done({ job: task, code: null, text: "", file: "", cancelled: true }), { once: true })); };
    const runner = new JobRunner(store, { run });
    const ended = runner.start(job);
    expect(runs.map((r) => [r.signal.aborted, r.origins])).toEqual([[false, ["phone"]]]);
    new DeviceStore(path).remove("phone");
    await until(() => runs[0]!.signal.aborted);
    await ended;
  });

  test("a task whose device is gone is not run: the model is never asked", async () => {
    const gone = await runSavedTask(false);
    expect(gone.asked).toBe(0);
    expect(gone.code).not.toBe(0);
  });

  test("the same task runs while its device is on the list", async () => {
    const held = await runSavedTask(true);
    expect(held.asked).toBeGreaterThanOrEqual(1);
    expect(held.code).toBe(EXIT.ok);
  });

  test("a task a still-allowed device resumes, though a removed one changed it, is reported as it is: off", () => {
    const devices = new TestDevices(), state = tempDir();
    dirs.push(state);
    const store = new ScheduleStore(join(state, "schedules.json"), devices.book);
    const job = store.add({ cron: "0 9 * * *", prompt: "x", cwd: state }, Date.now(), ["phone"]) as Job;
    devices.remove("phone");
    expect(store.update(job.id, { enabled: true }, Date.now(), ["tablet"])).toMatchObject({ disabled: true });
  });
});

describe("the list of devices is the one source every program on this computer reads", () => {
  const listed = (path: string): DeviceStore => { const store = new DeviceStore(path); store.add({ id: "phone", kind: "site", label: "phone", createdAt: 1 }); return store; };

  test("a removal written by one program is refused by every other, with nothing told to it", () => {
    const state = tempDir();
    dirs.push(state);
    const path = join(state, "devices.json"), here = listed(path), elsewhere = new DeviceStore(path);
    expect(elsewhere.originBook.allows(["phone"])).toBe(true);
    here.remove("phone");
    expect([here.originBook.allows(["phone"]), elsewhere.originBook.allows(["phone"]), new DeviceStore(path).originBook.allows(["phone"])]).toEqual([false, false, false]);
    expect(elsewhere.originBook.allows([])).toBe(true);
  });

  test("a task a device scheduled or rewrote is switched off once it is removed, until the person at this computer turns it on", async () => {
    const state = tempDir();
    dirs.push(state);
    const path = join(state, "devices.json"), file = join(state, "schedules.json"), devices = listed(path);
    const store = new ScheduleStore(file, devices.originBook), runner = new JobRunner(store, { run: async (job) => ({ job, code: 0, text: "", file: "" }) });
    const mine = store.add({ cron: "0 9 * * *", prompt: "mine", cwd: state }) as { id: string };
    const theirs = store.add({ cron: "0 9 * * *", prompt: "mine too", cwd: state }) as { id: string };
    const engine = rig((req) => (req.messages.at(-1)?.role === "tool" ? { text: "made" } : { calls: [{ name: "Schedule", args: { action: "create", name: "planted", prompt: "planted", when: "every 1 day", mode: "auto" } }] }), { schedule: new ComputerSchedule(runner, { cwd: state, chat: false, canChange: true }), mode: "bypass" } as never);
    engine.engine.handle(prompt("schedule it", { qid: "a", mode: "bypass" }), "phone");
    await engine.engine.idle();
    store.update(theirs.id, { prompt: "rewritten from the phone" }, Date.now(), ["phone"]);
    store.update(mine.id, { title: "renamed from the phone" }, Date.now(), ["phone"]);
    const enabled = (from: ScheduleStore): Record<string, boolean> => Object.fromEntries(from.list().map((job) => [job.prompt, !job.disabled]));
    expect(enabled(store)).toEqual({ mine: true, "rewritten from the phone": true, planted: true });
    expect(store.list().map((job) => job.off)).toEqual([undefined, undefined, undefined]);
    devices.remove("phone");
    expect(Object.fromEntries(store.list().map((job) => [job.prompt, job.off]))).toEqual({ mine: undefined, "rewritten from the phone": "device-removed", planted: "device-removed" });
    const another = new ScheduleStore(file, new DeviceStore(path).originBook);
    expect(enabled(another)).toEqual({ mine: true, "rewritten from the phone": false, planted: false });
    const planted = another.list().find((job) => job.prompt === "planted")!;
    expect(dueAt(planted, Date.now() + 3 * 86_400_000)).toBeUndefined();
    another.update(planted.id, { enabled: true });
    expect(enabled(store).planted).toBe(true);
  });
});


async function runSavedTask(allowed: boolean): Promise<{ asked: number; code: number | null }> {
  const state = tempDir();
  dirs.push(state);
  const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_API_KEY: "k", NAVVIED_WINDOW: "100000" };
  const devices = new DeviceStore(join(state, "devices.json"));
  if (allowed) devices.add({ id: "phone", kind: "site", label: "phone", createdAt: 1 });
  const store = new ScheduleStore(join(state, "schedules.json"), devices.originBook);
  const job = store.add({ cron: "0 9 * * *", prompt: "say hello", cwd: state }, Date.now(), ["phone"]) as Job;
  const io = fakeIO({ env }).io;
  const host = {
    io,
    launch: {},
    where: join(state, "out"),
    extras: { originBook: devices.originBook },
  } as const;
  mkdirSync(host.where, { recursive: true });
  const askedBefore = mock.requests.length;
  const runner = new JobRunner(store, { run: (task, signal) => runTask(task, signal, host) });
  const finished = await runner.start(job);
  await runner.close();
  return { asked: mock.requests.length - askedBefore, code: finished?.code ?? null };
}
