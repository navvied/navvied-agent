import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileSessionStore } from "../src/index.ts";
import { gitEnv } from "../src/git-env.ts";
import { pinRepository } from "../src/repository.ts";
import type { Message, ModelRequest } from "../src/types.ts";
import { removeTrees } from "../../protocol/test/support/cleanup.ts";
import { HOOK_MS, cleanupAll, prompt, rig, until, type Rig, type Step } from "./helpers.ts";

const folders: string[] = [];
afterAll(async () => { await cleanupAll(); await removeTrees(folders); }, HOOK_MS);

const TASK = "COUNT-THE-FILES", ANSWER = "HELPER-SAYS-42", SLOW = 60_000;
const isMain = (req: ModelRequest): boolean => req.tools.some((t) => t.name === "Agent");
const textOf = (m: Message | undefined): string => String(m?.content ?? "");
const all = (messages: readonly Message[]): string => JSON.stringify(messages);
const storeIn = (): { dir: string; store: FileSessionStore } => {
  const dir = mkdtempSync(join(tmpdir(), "navvied-kept-"));
  folders.push(dir);
  return { dir, store: new FileSessionStore(dir) };
};
const again = (dir: string): FileSessionStore => new FileSessionStore(dir);

const parent = (req: ModelRequest): Step => {
  const last = req.messages.at(-1);
  if (last?.role === "tool") return { text: "it is started" };
  if (textOf(last).includes("delegate")) return { calls: [{ name: "Agent", args: { description: "count", prompt: TASK, background: true } }] };
  return { text: `read: ${textOf(last)}` };
};
const working = (step: (req: ModelRequest) => Step) => (req: ModelRequest): Step => (isMain(req) ? parent(req) : step(req));
const askedHelper = (r: Rig): ModelRequest[] => r.provider.requests.filter((q) => !isMain(q));

const leftAtWork = async (dir: string, step: (req: ModelRequest) => Step = () => ({ text: "x", delayMs: SLOW })) => {
  const r = rig(working(step), { store: again(dir), sessionId: "s1", wake: true });
  r.send(prompt("delegate it"));
  await r.when(() => r.of("done").length > 0 && askedHelper(r).length > 0);
  return r;
};
const answered = (r: Rig): boolean => r.text().includes(ANSWER) && r.events.at(-1)?.ev === "done";
const mentions = (dir: string, id = "s1"): number => all((again(dir).load(id) ?? []).filter((m) => m.role === "user")).split(`finished: count]`).length - 1;

describe("a helper that works in the background when its engine goes away", () => {
  test("is counted as work of the conversation until its answer is read", async () => {
    const { dir } = storeIn();
    let changes = 0;
    const r = rig(working(() => ({ text: ANSWER, delayMs: 300 })), { store: again(dir), sessionId: "s1", wake: true, backgroundChanged: () => { changes++; } });
    r.send(prompt("delegate it"));
    await r.when(() => r.of("done").length > 0);
    expect(r.engine.background).toEqual({ helpers: 1, commands: 0 });
    await r.when(() => answered(r));
    expect(r.engine.background).toEqual({ helpers: 0, commands: 0 });
    expect(changes).toBeGreaterThanOrEqual(2);
    expect(again(dir).state("s1")).toMatchObject({ helpers: [{ id: "helper1", what: "count" }] });
    again(dir).remove("s1");
    expect(existsSync(join(dir, "helpers", "s1"))).toBe(false);
  });

  test("goes on after a clean close, in its own conversation, and its answer is read once", async () => {
    const { dir } = storeIn();
    let step = 0;
    const first = await leftAtWork(dir, () => (step++ === 0 ? { calls: [{ name: "Glob", args: { pattern: "*" } }] } : { text: "x", delayMs: SLOW }));
    await first.when(() => askedHelper(first).length > 1);
    first.engine.close();
    await first.engine.idle();
    const next = rig(working(() => ({ text: ANSWER })), { store: again(dir), sessionId: "s1", wake: true });
    await next.when(() => answered(next));
    const [asked] = askedHelper(next);
    expect(all(asked!.messages)).toContain(TASK);
    expect(all(asked!.messages)).toContain("Glob");
    expect(all(asked!.messages)).toContain("navvied was closed before this was finished");
    next.engine.close();
    expect(mentions(dir)).toBe(1);
    const third = rig(working(() => ({ text: ANSWER })), { store: again(dir), sessionId: "s1", wake: true });
    await third.engine.idle();
    expect(third.provider.requests).toEqual([]);
    expect(mentions(dir)).toBe(1);
  });

  test("an answer that was ready but not read yet is read by the next engine, without the work being done again", async () => {
    const { dir, store } = storeIn();
    store.save("s1", [{ role: "user", content: "delegate it" }], { apart: [{ id: "helper1", what: "count", at: Date.now(), crashes: 0, origins: [], answer: "[Helper helper1 finished: count]\nHELPER-SAYS-42", task: { prompt: TASK, mode: "edits", modeFrom: [], conversation: "c1" } }] });
    const r = rig(working(() => ({ text: "never" })), { store: again(dir), sessionId: "s1", wake: true });
    await r.when(() => answered(r));
    expect(askedHelper(r)).toEqual([]);
    expect(mentions(dir)).toBe(1);
  });

  test("a third crash ends it, and the conversation is told", async () => {
    const { dir, store } = storeIn();
    const left = { id: "helper1", what: "count", at: Date.now(), origins: [], task: { prompt: TASK, mode: "edits" as const, modeFrom: [], conversation: "c1" } };
    store.save("s1", [{ role: "user", content: "delegate it" }], { apart: [{ ...left, crashes: 1 }] });
    const second = rig(working(() => ({ text: "x", delayMs: SLOW })), { store: again(dir), sessionId: "s1", wake: true });
    await until(() => second.provider.requests.length > 0);
    expect(again(dir).state("s1")!.apart![0]!.crashes).toBe(2);
    const third = rig(working(() => ({ text: ANSWER })), { store: again(dir), sessionId: "s1", wake: true });
    await third.when(() => third.of("done").length > 0);
    expect(askedHelper(third)).toEqual([]);
    expect(third.text()).toContain("could not finish");
    expect(again(dir).state("s1")?.apart).toBeUndefined();
  });

  test("one older than a day is not run again, and the conversation is told", async () => {
    const { dir, store } = storeIn();
    store.save("s1", [{ role: "user", content: "delegate it" }], { apart: [{ id: "helper1", what: "count", at: Date.now() - 25 * 3_600_000, crashes: 0, closed: true, origins: [], task: { prompt: TASK, mode: "edits", modeFrom: [], conversation: "c1" } }] });
    const r = rig(working(() => ({ text: ANSWER })), { store: again(dir), sessionId: "s1", wake: true });
    await r.when(() => r.of("done").length > 0);
    expect(askedHelper(r)).toEqual([]);
  });

  test("a slow step that is no helper is not run twice: its outcome is told as unknown", async () => {
    const { dir, store } = storeIn();
    store.save("s1", [{ role: "user", content: "fetch it" }], { apart: [{ id: "work1", what: "Fetch the page", at: Date.now(), crashes: 0, origins: [] }] });
    const r = rig(working(() => ({ text: "never" })), { store: again(dir), sessionId: "s1", wake: true });
    await r.when(() => r.of("done").length > 0);
    expect(r.text()).toContain("may or may not have run");
  });

  test("the work of a removed device is not taken up", async () => {
    const { dir, store } = storeIn();
    store.save("s1", [{ role: "user", content: "delegate it" }], { apart: [{ id: "helper1", what: "count", at: Date.now(), crashes: 0, origins: ["gone"], task: { prompt: TASK, mode: "edits", modeFrom: [], conversation: "c1" } }] });
    const r = rig(working(() => ({ text: ANSWER })), { store: again(dir), sessionId: "s1", wake: true });
    r.devices.removeUnheard("gone");
    await until(() => again(dir).state("s1")?.apart === undefined, 5_000);
    expect(r.provider.requests).toEqual([]);
    expect(r.engine.background.helpers).toBe(0);
  });

  test("the person's Stop ends it too, also when the turn that started it is over; nothing comes back later or after a restart, and the next message says what was stopped", async () => {
    const { dir } = storeIn();
    const first = await leftAtWork(dir);
    first.send({ cmd: "cancel" });
    await first.engine.idle();
    expect(first.engine.background.helpers).toBe(0);
    first.engine.close();
    await first.engine.idle();
    const next = rig(working(() => ({ text: ANSWER })), { store: again(dir), sessionId: "s1", wake: true });
    await next.engine.idle();
    expect(next.provider.requests).toEqual([]);
    await next.turn(prompt("and now?"));
    expect(all(next.provider.requests.at(-1)!.messages)).toContain("Stopped with you: helper1.");
    expect(mentions(dir)).toBe(0);
  });

  test("a finished helper goes on with what it knows, also after a restart", async () => {
    const { dir } = storeIn();
    const first = rig(working(() => ({ text: ANSWER })), { store: again(dir), sessionId: "s1", wake: true });
    first.send(prompt("delegate it"));
    await first.when(() => answered(first));
    first.engine.close();
    await first.engine.idle();
    const asks = (req: ModelRequest): Step => (textOf(req.messages.filter((m) => !m.context).at(-1)).includes("ask it") ? { calls: [{ name: "Agent", args: { to: "helper1", prompt: "WHICH-ONES" } }] } : { text: "told" });
    const next = rig((req) => (isMain(req) ? asks(req) : { text: "THE-CSS-ONES" }), { store: again(dir), sessionId: "s1", wake: true });
    await next.turn(prompt("ask it"));
    const [helper] = askedHelper(next);
    for (const words of [TASK, ANSWER, "WHICH-ONES"]) expect(all(helper!.messages)).toContain(words);
    const answer = next.provider.requests.at(-1)!.messages.findLast((m) => m.role === "tool");
    expect(textOf(answer)).toBe("THE-CSS-ONES");
    expect(next.of("tool").findLast((e) => e.name === "Agent")!.output).toBe("THE-CSS-ONES");
  });

  test("a helper stopped by its id is over for good", async () => {
    const { dir } = storeIn();
    const first = await leftAtWork(dir);
    first.send({ cmd: "job.stop", id: "helper1" });
    await first.when(() => first.engine.background.helpers === 0 && first.of("done").length > 1);
    first.engine.close();
    expect(again(dir).state("s1")?.apart).toBeUndefined();
  });

  test("an engine that turns to another conversation puts the work down, and it goes on when its own is opened again", async () => {
    const { dir, store } = storeIn();
    store.save("s2", [{ role: "user", content: "another one" }]);
    let done = false;
    const r = rig(working(() => (done ? { text: ANSWER } : { text: "x", delayMs: SLOW })), { store: again(dir), sessionId: "s1", wake: true });
    r.send(prompt("delegate it"));
    await r.when(() => r.of("done").length > 0 && askedHelper(r).length > 0);
    r.send({ cmd: "load", id: "s2" });
    expect(r.engine.background.helpers).toBe(0);
    done = true;
    r.send({ cmd: "load", id: "s1" });
    await r.when(() => answered(r));
    expect(mentions(dir)).toBe(1);
    expect(all(again(dir).load("s2")!)).not.toContain(ANSWER);
  });

  test("a conversation that is deleted takes the helpers' own conversations with it", async () => {
    const { dir } = storeIn();
    const first = await leftAtWork(dir);
    expect(readdirSync(join(dir, "helpers", "s1")).length).toBe(1);
    first.engine.close();
    again(dir).remove("s1");
    await first.engine.idle();
    expect(existsSync(join(dir, "helpers", "s1"))).toBe(false);
    expect(again(dir).has("s1")).toBe(false);
  });

  test("one that works in its own copy of the project goes on in that same copy", async () => {
    const { dir } = storeIn(), project = mkdtempSync(join(tmpdir(), "navvied-kept-project-"));
    folders.push(project);
    const git = (...args: string[]): void => { execFileSync("git", args, { cwd: project, env: gitEnv(), stdio: "ignore" }); };
    git("init", "-q"); git("config", "user.email", "t@example.com"); git("config", "user.name", "t");
    writeFileSync(join(project, "a.txt"), "one\n"); git("add", "."); git("commit", "-qm", "first");
    const copyOf = (): string => again(dir).state("s1")!.apart![0]!.task!.copy!;
    const delegating = (step: (req: ModelRequest) => Step) => (req: ModelRequest): Step => (isMain(req) && textOf(req.messages.at(-1)).includes("delegate") ? { calls: [{ name: "Agent", args: { description: "count", prompt: TASK, agent: "worker", background: true } }] } : working(step)(req));
    const options = () => ({ store: again(dir), sessionId: "s1", wake: true, cwd: project, repository: pinRepository(project)!, agents: [{ name: "worker", description: "works", prompt: "work", tools: ["Write"], isolation: "worktree" as const }] });
    const wrote = (req: ModelRequest): boolean => req.messages.some((m) => m.role === "tool");
    const first = rig(delegating((req) => (wrote(req) ? { text: "x", delayMs: SLOW } : { calls: [{ name: "Write", args: { file_path: join(copyOf(), "b.txt"), content: "two\n" } }] })), options());
    first.send(prompt("delegate it", { mode: "bypass" }));
    await until(() => askedHelper(first).length > 1);
    const copy = copyOf();
    first.engine.close();
    await first.engine.idle();
    const next = rig(delegating(() => ({ text: ANSWER })), options());
    await next.when(() => answered(next));
    expect(next.text()).toContain(copy);
    expect(readFileSync(join(copy, "b.txt"), "utf8")).toBe("two\n");
    expect(existsSync(join(project, "b.txt"))).toBe(false);
    folders.push(copy);
  });
});
