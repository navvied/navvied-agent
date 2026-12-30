import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { FileSessionStore, GO_ON, gitEnv } from "@navvied/engine";
import { createHub } from "../src/commands/hub.ts";
import { openTurnsDir, sessionsDir } from "../src/config.ts";
import { endHub, fakeIO, remove, tempDir, until, isStray, refuseStray } from "./helpers.ts";

const TASK = "COUNT-THE-FILES", ANSWER = "HELPER-SAYS-42", READ = "the helper answered 42";
interface Asked { messages: { role: string; content?: unknown }[]; stream?: boolean }

const dirs: string[] = [];
const temp = (): string => { const dir = tempDir(); dirs.push(dir); return dir; };
const asked: string[] = [];
let answerHelper = (): void => {}, helperAnswers: Promise<void>, readsOn: Promise<void> | undefined;
const holdHelper = (): void => { helperAnswers = new Promise((done) => { answerHelper = done; }); };

const sse = (chunks: unknown[]): Response => new Response(`${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
const says = (text: string): Response => sse([{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }]);
const calls = (name: string, args: unknown): Response => sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: `c${asked.length}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] }, { choices: [{ delta: {}, finish_reason: "tool_calls" }] }]);
const isHelper = (all: string): boolean => all.includes(TASK) && !all.includes("please delegate");

let server: ReturnType<typeof Bun.serve>;
beforeAll(() => {
  server = Bun.serve({
    port: 0, idleTimeout: 0,
    async fetch(req) {
      if (isStray(req)) return refuseStray();
      const body = await req.json() as Asked, all = JSON.stringify(body.messages);
      if (!body.stream) return Response.json({ choices: [{ message: { content: "S" } }] });
      asked.push(all);
      if (isHelper(all)) { await helperAnswers; return says(ANSWER); }
      const said = String(body.messages.findLast((m) => m.role === "user" && String(m.content).length)?.content ?? "");
      if (said.includes(ANSWER) || said === GO_ON) { await readsOn; return says(READ); }
      if (body.messages.at(-1)?.role === "tool") return says("it is started");
      if (said.includes("please delegate")) return calls("Agent", { description: "count", prompt: TASK, background: true });
      if (said.includes("please serve")) return calls("Bash", { command: "sleep 600", run_in_background: true });
      return says("ok");
    },
  });
});
afterAll(() => { void server.stop(true); dirs.forEach(remove); });

type Ev = { ev: string; id?: string; text?: string; status?: string; background?: unknown; items?: { id: string; state?: string }[] };
const started = (state: string, work: string) => {
  const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: `http://127.0.0.1:${server.port}/v1`, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" };
  let stopped = false;
  const hub = createHub({ json: false, yes: false, thinking: false, cwd: work }, fakeIO({ env }).io, { watch: false, engine: true, stop: () => { stopped = true; } });
  const got: Ev[] = [];
  const window = hub.attach({ owner: true, send: (line) => { got.push(JSON.parse(String(line)) as Ev); } }, 0);
  const saved = (id: string): string => { const file = join(sessionsDir(env), `${id}.jsonl`); return existsSync(file) ? readFileSync(file, "utf8") : ""; };
  const ids = (): string[] => (existsSync(sessionsDir(env)) ? readdirSync(sessionsDir(env)) : []).filter((f) => f.endsWith(".jsonl")).map((f) => f.slice(0, -6));
  return { env, hub, got, saved, ids, isStopped: () => stopped, send: (cmd: object) => { window.command(JSON.stringify(cmd)); }, notes: (): string[] => (existsSync(openTurnsDir(env)) ? readdirSync(openTurnsDir(env)) : []) };
};
type Hub = ReturnType<typeof started>;
const turnsOver = (h: Hub): number => h.got.filter((e) => e.ev === "done").length;
const say = async (h: Hub, text: string, mode = "edits"): Promise<string> => {
  const over = turnsOver(h), before = h.ids();
  h.send({ cmd: "prompt", text, qid: crypto.randomUUID(), mode });
  await until(() => turnsOver(h) > over);
  return h.ids().find((id) => !before.includes(id)) ?? "";
};
const helperAtWork = async (h: Hub): Promise<string> => {
  holdHelper();
  asked.length = 0;
  const id = await say(h, "please delegate");
  await until(() => asked.some(isHelper));
  return id;
};
const times = (text: string, part: string): number => text.split(part).length - 1;
const reads = (h: Hub, id: string): Promise<void> => until(() => h.saved(id).includes(READ));
const lastJob = (h: Hub): string | undefined => h.got.findLast((e) => e.ev === "job")?.status;

describe("work in the background when the person looks at something else", () => {
  test("a helper's answer reaches its own conversation when another saved one was opened, and only that one", async () => {
    const h = started(temp(), temp());
    const other = await say(h, "hello first");
    h.send({ cmd: "new" });
    const own = await helperAtWork(h);
    h.send({ cmd: "load", id: other });
    await until(() => h.got.some((e) => e.ev === "loaded" && e.id === other));
    answerHelper();
    await reads(h, own);
    expect(h.saved(other)).not.toContain(ANSWER);
    h.got.length = 0;
    h.send({ cmd: "load", id: own });
    await until(() => h.got.some((e) => e.ev === "loaded" && e.id === own && JSON.stringify(e).includes(READ)));
    await endHub(h.hub);
  });

  test("a helper's answer reaches its own conversation when a new one was begun, which shows that it is at work", async () => {
    const h = started(temp(), temp());
    const own = await helperAtWork(h);
    h.send({ cmd: "new" });
    await until(() => h.got.some((e) => e.ev === "background" && JSON.stringify(e).includes(own)));
    await say(h, "hello there");
    answerHelper();
    await reads(h, own);
    await until(() => !JSON.stringify(h.got.findLast((e) => e.ev === "background")).includes(own));
    expect(h.ids().filter((id) => id !== own).some((id) => h.saved(id).includes(ANSWER))).toBe(false);
    await endHub(h.hub);
  });

  test("a command goes on when a new or another conversation is opened, and is still its own conversation's", async () => {
    const h = started(temp(), temp());
    const other = await say(h, "hello first");
    h.send({ cmd: "new" });
    const own = await say(h, "please serve", "bypass");
    expect(lastJob(h)).toBe("running");
    h.send({ cmd: "new" });
    await say(h, "hello again");
    h.send({ cmd: "load", id: other });
    await until(() => h.got.some((e) => e.ev === "loaded" && e.id === other));
    h.got.length = 0;
    h.send({ cmd: "load", id: own });
    await until(() => h.got.some((e) => e.ev === "loaded" && e.id === own));
    expect(lastJob(h)).toBe("running");
    h.send({ cmd: "job.stop", id: "job1" });
    await until(() => lastJob(h) === "stopped");
    await endHub(h.hub);
  });

  test("deleting the conversation ends its helper and leaves nothing of it", async () => {
    const h = started(temp(), temp());
    const own = await helperAtWork(h);
    h.send({ cmd: "remove", id: own });
    await until(() => !h.ids().includes(own));
    answerHelper();
    await say(h, "hello there");
    expect(h.ids()).not.toContain(own);
    expect(h.notes().filter((n) => n.includes(own))).toEqual([]);
    await endHub(h.hub);
  });

  test("a Stop pressed while a turn is still starting ends that turn and the helper that was at work before it", async () => {
    const h = started(temp(), temp()), own = await helperAtWork(h), over = turnsOver(h);
    h.send({ cmd: "prompt", text: "hello again", qid: "starting" });
    h.send({ cmd: "agent.stop", id: own });
    await until(() => turnsOver(h) > over);
    expect(h.got.findLast((e) => e.ev === "done")).toMatchObject({ stop: "cancelled" });
    await until(() => new FileSessionStore(sessionsDir(h.env)).state(own)?.apart === undefined);
    answerHelper();
    await endHub(h.hub);
    expect(h.saved(own)).not.toContain(ANSWER);
  });

  test("a new conversation in the same project works in its own copy while a helper is at work there", async () => {
    const project = temp();
    const git = (...args: string[]): void => { execFileSync("git", args, { cwd: project, env: gitEnv(), stdio: "ignore" }); };
    git("init", "-q"); git("config", "user.email", "t@example.com"); git("config", "user.name", "t"); git("commit", "-q", "--allow-empty", "-m", "first");
    const h = started(temp(), project), own = await helperAtWork(h);
    h.send({ cmd: "new" });
    await say(h, "hello there");
    expect(h.got.some((e) => e.ev === "copy")).toBe(true);
    answerHelper();
    await reads(h, own);
    await endHub(h.hub);
  });

  test("turning an agent off ends its helper; turned on again it takes up what the person gave it, and the answer is read once", async () => {
    const h = started(temp(), temp());
    h.send({ cmd: "agent.save", name: "Rio", soul: "You are Rio, a careful reviewer.", team: "web" });
    await until(() => h.got.some((e) => e.ev === "agents" && e.items?.length === 1));
    const { id } = h.got.find((e) => e.ev === "agents" && e.items?.length === 1)!.items![0]!;
    holdHelper();
    asked.length = 0;
    h.send({ cmd: "agent.message", to: "Rio", text: "please delegate" });
    await until(() => asked.some(isHelper) && h.saved(id).includes("it is started"));
    h.send({ cmd: "agent.stop", id });
    await until(() => { const kept = new FileSessionStore(sessionsDir(h.env)).state(id); return kept?.apart === undefined && kept?.helpers?.[0]?.id === "helper1"; });
    h.send({ cmd: "agent.wake", id });
    await until(() => asked.filter(isHelper).length === 2);
    answerHelper();
    await reads(h, id);
    expect(times(JSON.stringify(new FileSessionStore(sessionsDir(h.env)).load(id)), "finished: count]")).toBe(1);
    await endHub(h.hub);
  });

  test("a copy of the conversation does not do the helper's work a second time", async () => {
    const h = started(temp(), temp());
    const own = await helperAtWork(h);
    h.send({ cmd: "fork", id: own });
    await until(() => h.got.some((e) => e.ev === "forked"));
    const copy = h.ids().find((id) => id !== own)!, before = asked.filter(isHelper).length;
    h.send({ cmd: "load", id: copy });
    await until(() => h.got.some((e) => e.ev === "loaded" && e.id === copy));
    await say(h, "hello there");
    expect(asked.filter(isHelper).length).toBe(before);
    answerHelper();
    await reads(h, own);
    expect(h.saved(copy)).not.toContain(ANSWER);
    await endHub(h.hub);
  });
});

describe("a helper at work when the engine goes away", () => {
  const goesOn = async (state: string, work: string, own: string): Promise<void> => {
    asked.length = 0;
    const next = started(state, work);
    await until(() => asked.some(isHelper));
    answerHelper();
    await reads(next, own);
    await until(() => next.notes().length === 0);
    expect(times(JSON.stringify(new FileSessionStore(sessionsDir(next.env)).load(own)), "finished: count]")).toBe(1);
    expect(asked.filter(isHelper).length).toBe(1);
    await endHub(next.hub);
    asked.length = 0;
    const third = started(state, work);
    third.send({ cmd: "load", id: own });
    await until(() => third.got.some((e) => e.ev === "loaded"));
    expect(asked).toEqual([]);
    await endHub(third.hub);
  };

  test("is gone on with after a crash, without anyone opening the conversation, and answers once", async () => {
    const state = temp(), work = temp(), crashed = temp();
    const h = started(state, work), own = await helperAtWork(h);
    expect(h.notes()).toEqual([`agent-${own}.json`]);
    cpSync(state, crashed, { recursive: true });
    await endHub(h.hub);
    await goesOn(crashed, work, own);
  });

  test("does not hold up a close, and is gone on with after it", async () => {
    const state = temp(), work = temp();
    const h = started(state, work), own = await helperAtWork(h);
    await h.hub.stop();
    await goesOn(state, work, own);
  });

  const cutWhileReading = async (state: string, leave: (h: Hub) => Promise<string>, work = temp()): Promise<void> => {
    let readOn = (): void => {};
    readsOn = new Promise((done) => { readOn = done; });
    const h = started(state, work), own = await helperAtWork(h);
    answerHelper();
    await until(() => asked.some((all) => all.includes(`finished: count]`)));
    const left = await leave(h);
    readsOn = undefined;
    asked.length = 0;
    const next = started(left, work);
    await reads(next, own);
    await until(() => next.notes().length === 0);
    expect(new FileSessionStore(sessionsDir(next.env)).state(own)?.turnOpen).toBeUndefined();
    expect(times(JSON.stringify(new FileSessionStore(sessionsDir(next.env)).load(own)), "finished: count]")).toBe(1);
    expect(asked.some(isHelper)).toBe(false);
    readOn();
    await endHub(next.hub);
  };

  test("an answer that was being read when the engine died is read on after it", async () => {
    const state = temp(), crashed = temp();
    let old: Hub | undefined;
    await cutWhileReading(state, async (h) => { cpSync(state, crashed, { recursive: true }); old = h; return crashed; });
    await endHub(old!.hub);
  });

  test("an answer that was being read when the engine was closed is read on after it", async () => {
    const state = temp();
    await cutWhileReading(state, async (h) => { await h.hub.stop(); return state; });
  });

  test("a stop that waits for rest waits for the helper too", async () => {
    const h = started(temp(), temp()), own = await helperAtWork(h);
    h.send({ cmd: "engine.stop", whenIdle: true });
    await until(() => h.got.some((e) => e.ev === "engine.busy"));
    h.send({ cmd: "engine.stop", whenIdle: true, waitSeconds: 60 });
    expect(h.isStopped()).toBe(false);
    answerHelper();
    await until(() => h.isStopped());
    expect(h.saved(own)).toContain(READ);
    await endHub(h.hub);
  });
});
