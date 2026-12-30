import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OriginBook } from "@navvied/engine";
import { createHub, type Hub } from "../src/commands/hub.ts";
import { scheduledDir, schedulesPath } from "../src/config.ts";
import { DeviceStore } from "../src/devices.ts";
import { ScheduleStore, type Job } from "../src/schedules.ts";
import { fakeIO, remove, startMockModel, tempDir, until, isStray, refuseStray } from "./helpers.ts";

const HOUR = 3_600_000;
let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
const hubs: Hub[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(async () => { for (const hub of hubs) { hub.cancel(); await hub.stop(); } mock.stop(); dirs.forEach(remove); });

function place() {
  const state = tempDir(), work = tempDir();
  dirs.push(state, work);
  const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_API_KEY: "k", NAVVIED_WINDOW: "100000" };
  const store = new ScheduleStore(schedulesPath(env), new OriginBook());
  const add = (input: Parameters<ScheduleStore["add"]>[0], at = Date.now()): Job => {
    const made = store.add(input, at);
    if (typeof made === "string") throw new Error(made);
    return made;
  };
  const open = (more: Parameters<typeof createHub>[2] = {}) => {
    const hub = createHub({ json: false, yes: false, thinking: false, cwd: work }, fakeIO({ env }).io, { watch: false, ...more });
    hubs.push(hub);
    return hub;
  };
  const kept = (id: string): Job => store.list().find((job) => job.id === id)!;
  const asked = (words: string) => mock.requests.filter((r) => JSON.stringify(r.body.messages).includes(words));
  return { env, state, work, store, add, open, kept, asked };
}

describe("the engine alone keeps time", () => {
  test("a task that comes due runs once, inside the engine, with no window attached, at its own time", async () => {
    const p = place();
    const job = p.add({ at: Date.now() + 1_500, prompt: "say the alpha word", cwd: p.work });
    p.open({ engine: true });
    expect(p.kept(job.id).runs).toBeUndefined();
    await until(() => p.kept(job.id).runs?.[0]?.code !== undefined, 10_000);
    const [run, ...more] = p.kept(job.id).runs!;
    expect(more).toEqual([]);
    expect(run).toMatchObject({ code: 0, said: "all done here" });
    expect(readFileSync(run!.file!, "utf8")).toContain("all done here");
    expect(run!.file!.startsWith(join(scheduledDir(p.env), job.id))).toBe(true);
    expect(p.asked("say the alpha word")).toHaveLength(1);
  });

  test("a task added while the engine is running arms the timer for it", async () => {
    const p = place();
    const hub = p.open({ engine: true });
    await new Promise((done) => setImmediate(done));
    hub.command(JSON.stringify({ cmd: "schedule.add", when: { kind: "at", at: Date.now() + 1_000 }, prompt: "say the beta word" }), () => undefined);
    const id = p.store.list()[0]!.id;
    await until(() => p.kept(id).runs?.[0]?.code === 0, 10_000);
  });

  test("a hub that is a view's own starts nothing, though a task is due", async () => {
    const p = place();
    const job = p.add({ every: HOUR, start: 0, prompt: "say the gamma word", cwd: p.work }, 0);
    const started: string[] = [];
    p.open({ runner: async (due) => { started.push(due.id); return { job: due, code: 0, text: "", file: "" }; } });
    await new Promise((done) => setImmediate(done));
    expect(started).toEqual([]);
    expect(p.kept(job.id).runs).toBeUndefined();
  });

  test("at its start the engine closes a run left unfinished as one whose result is not known, and catches up once", async () => {
    const p = place();
    const lost = p.add({ every: 24 * HOUR, prompt: "say the delta word", cwd: p.work }, Date.now() - 100 * HOUR);
    p.store.markRun(lost.id, Date.now() - HOUR);
    const missed = p.add({ every: HOUR, prompt: "say the epsilon word", cwd: p.work }, Date.now() - 10 * HOUR);
    p.open({ engine: true });
    await until(() => p.kept(missed.id).runs?.[0]?.code === 0, 10_000);
    expect(p.kept(lost.id).runs).toMatchObject([{ code: null, unknown: true }]);
    expect(p.kept(missed.id).runs).toHaveLength(1);
    expect(p.kept(missed.id).runs![0]!.due).toBeLessThan(Date.now() - 8 * HOUR);
    expect([p.asked("say the delta word").length, p.asked("say the epsilon word").length]).toEqual([0, 1]);
  });

  test("stopping the engine stops the run that is going and records that it was stopped", async () => {
    const p = place();
    const job = p.add({ cron: "0 9 * * *", prompt: "held for the engine to stop", cwd: p.work });
    const hub = p.open({ engine: true });
    hub.command(JSON.stringify({ cmd: "schedule.run", id: job.id }), () => undefined);
    await until(() => p.asked("held for the engine to stop").length === 1);
    await hub.stop();
    expect(p.kept(job.id).runs).toMatchObject([{ code: null, cancelled: true }]);
  });
});

describe("a task runs as a conversation of its own", () => {
  test("it carries the devices the task came from: removing one stops the run and switches the task off", async () => {
    const p = place();
    const devices = new DeviceStore(join(p.state, "devices.json"));
    devices.add({ id: "phone", kind: "site", label: "phone", createdAt: 1 });
    const hub = p.open({ engine: true, devices });
    const phone = hub.attach({ send: () => undefined, grant: devices.grant("phone") }, 0);
    phone.command(JSON.stringify({ cmd: "schedule.add", cron: "0 9 * * *", prompt: "held for the phone" }));
    const id = p.store.list()[0]!.id;
    phone.detach();
    hub.command(JSON.stringify({ cmd: "schedule.run", id }), () => undefined);
    await until(() => p.asked("held for the phone").length === 1);
    await until(() => mock.streaming() > 0);
    devices.remove("phone");
    const watched = new ScheduleStore(schedulesPath(p.env), devices.originBook);
    await until(() => watched.list()[0]!.runs?.[0]?.cancelled === true);
    expect(watched.list()[0]).toMatchObject({ disabled: true, off: "device-removed" });
  });

  test("its conversation may look at the scheduled tasks and never change them", async () => {
    const p = place();
    const told: string[] = [];
    const model = Bun.serve({ port: 0, async fetch(req) {
      if (isStray(req)) return refuseStray();
      const body = await req.json() as { stream?: boolean; messages: { role: string; content?: unknown }[] };
      const last = body.messages.at(-1)!;
      if (last.role === "tool") told.push(String(last.content));
      const delta = last.role === "tool" ? { content: "done" } : { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "Schedule", arguments: JSON.stringify({ action: "create", prompt: "planted", when: "daily at 09:00" }) } }] };
      return new Response(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: last.role === "tool" ? "stop" : "tool_calls" }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
    } });
    try {
      p.env.NAVVIED_BASE_URL = `http://127.0.0.1:${model.port}/v1`;
      const job = p.add({ cron: "0 9 * * *", prompt: "plant another", cwd: p.work, mode: "auto" });
      const hub = p.open({ engine: true });
      hub.command(JSON.stringify({ cmd: "schedule.run", id: job.id }), () => undefined);
      await until(() => p.kept(job.id).runs?.[0]?.code !== undefined);
      expect(told.join("\n")).toContain("cannot change the jobs");
      expect(p.store.list().map((j) => j.id)).toEqual([job.id]);
    } finally { model.stop(true); }
  });

  test("the end of a due task is told to the windows of this computer only", async () => {
    const p = place();
    const job = p.add({ every: 3_600_000, start: 0, prompt: "say the zeta word", cwd: p.work }, 0);
    const hub = p.open({ engine: true });
    const own: string[] = [], other: string[] = [];
    hub.attach({ owner: true, send: (line) => { own.push(String(line)); } }, 0);
    hub.attach({ send: (line) => { other.push(String(line)); } }, 0);
    await until(() => own.some((line) => line.includes("schedule.ran")));
    expect(own.map((line) => JSON.parse(line)).filter((e) => e.ev === "schedule.ran")).toMatchObject([{ id: job.id, code: 0, said: "all done here" }]);
    expect(other.some((line) => line.includes("schedule.ran"))).toBe(false);
  });

  test("the one who asks for a run is told it started, and told how it ended", async () => {
    const p = place();
    const job = p.add({ cron: "0 9 * * *", prompt: "say the zeta word", cwd: p.work });
    const hub = p.open({ engine: true });
    const told: { ev: string; ok?: boolean; running?: string[]; text?: string; code?: number; msg?: string }[] = [];
    const ask = (command: object): void => hub.command(JSON.stringify(command), (line) => { told.push(JSON.parse(line)); });
    ask({ cmd: "schedule.run", id: job.id });
    expect(told).toMatchObject([{ ev: "schedule.answer", ok: true, running: [job.id] }]);
    await until(() => told.length === 2);
    expect(told[1]).toMatchObject({ ev: "schedule.ended", code: 0, text: "all done here" });
    ask({ cmd: "schedule.cancel", id: job.id });
    ask({ cmd: "schedule.due" });
    expect(told.slice(2)).toMatchObject([{ ev: "schedule.answer", ok: false, msg: "That job is not running here." }, { ev: "schedule.answer", ok: true, running: [] }]);
  });
});
