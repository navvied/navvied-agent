import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultTools } from "../src/index.ts";
import { commandHooks } from "../src/hooks.ts";
import { killShell } from "../src/tools/bash.ts";
import { executeCode } from "../src/tools/execute-code.ts";
import type { ModelRequest, Tool } from "../src/types.ts";
import { HOOK_MS, cleanupAll, prompt, rig, until } from "./helpers.ts";

afterAll(cleanupAll, HOOK_MS);

const LONG_MS = 30_000;
const SOON_MS = 4_000;
const node = (code: string): string => `${JSON.stringify(process.execPath.replaceAll("\\", "/"))} -e ${JSON.stringify(code)}`;
const longCommand = node(`console.log('building'); setTimeout(() => console.log('built'), ${LONG_MS})`);
const wordsOf = (m: ModelRequest["messages"][number] | undefined): string => (typeof m?.content === "string" ? m.content : (m?.content ?? []).map((p) => (p.type === "text" ? p.text : "")).join(""));
const said = (req: ModelRequest): string => req.messages.filter((m) => m.role === "user" && !m.context).map(wordsOf).join("\n");
const lastRequest = (r: ReturnType<typeof rig>): string => JSON.stringify(r.provider.requests.at(-1)!.messages);
const agent = { agent: "a1", name: "Nora" };
const soon = async (r: ReturnType<typeof rig>, pred: () => boolean): Promise<number> => { const from = performance.now(); await until(pred, SOON_MS); return performance.now() - from; };
const outputs = (r: ReturnType<typeof rig>): string[] => r.of("tool").filter((e) => e.status !== "running").map((e) => String(e.output));

describe("a message from the person while work is under way", () => {
  test("a long command goes on in the background and the message is read at once", async () => {
    const r = rig((req) => (said(req).includes("hello") ? { text: "read it" } : { calls: [{ name: "Bash", args: { command: longCommand } }] }));
    r.send(prompt("build", { mode: "auto" }));
    await r.when(() => r.of("tool").some((e) => e.live?.includes("building")));
    r.send(prompt("hello", { qid: "q" }));
    await soon(r, () => r.text().includes("read it"));
    expect(outputs(r)[0]).toContain("still running as job1");
    expect(outputs(r)[0]).toContain("building");
    expect(r.of("taken").some((e) => e.qid === "q")).toBe(true);
    r.cleanup();
  });

  test("waiting for a background command ends when the message comes", async () => {
    const r = rig((req, n) => (said(req).includes("hello") ? { text: "read it" } : n === 0 ? { calls: [{ name: "Bash", args: { command: longCommand, run_in_background: true } }] } : { calls: [{ name: "BashOutput", args: { job_id: "job1", until: "built", wait: 100 } }] }));
    r.send(prompt("build", { mode: "auto" }));
    await r.when(() => r.of("tool").some((e) => e.name === "BashOutput" && e.status === "running" && e.input !== undefined));
    r.send(prompt("hello"));
    await soon(r, () => r.text().includes("read it"));
    r.cleanup();
  });

  test("a question that waits is put away: the message is the answer", async () => {
    const r = rig((req) => (said(req).includes("blue") ? { text: "read it" } : { calls: [{ name: "AskUserQuestion", args: { questions: [{ question: "Which colour?", header: "Colour", options: [{ label: "Red" }, { label: "Green" }] }] } }] }), { attended: () => true });
    r.send(prompt("paint", { mode: "auto" }));
    await r.when(() => r.of("question").length === 1);
    r.send(prompt("blue please"));
    await soon(r, () => r.text().includes("read it"));
    expect(outputs(r)[0]).toContain("wrote a message instead");
    r.cleanup();
  });

  test("a command that waits for approval is not run and not called refused", async () => {
    const r = rig((req) => (said(req).includes("other") ? { text: "read it" } : { calls: [{ name: "Bash", args: { command: "touch made-it" } }] }), { attended: () => true });
    r.send(prompt("go", { mode: "ask" }));
    await r.when(() => r.of("approval").length === 1);
    r.send(prompt("use the other folder"));
    await soon(r, () => r.text().includes("read it"));
    expect(r.of("settled").length).toBe(1);
    expect(outputs(r)[0]).toContain("[not run: the person sent a new message first]");
    expect(outputs(r)[0]).not.toContain("denied");
    r.cleanup();
  });

  test("a model that has said nothing yet starts again with the message", async () => {
    const r = rig((req) => (said(req).includes("hello") ? { text: "read it" } : { delayMs: LONG_MS }));
    r.send(prompt("think", { mode: "auto" }));
    await until(() => r.provider.requests.length === 1);
    r.send(prompt("hello"));
    await soon(r, () => r.text().includes("read it"));
    expect(said(r.provider.requests.at(-1)!)).toContain("think");
    expect(r.of("done").map((e) => e.stop)).toEqual(["end_turn"]);
    r.cleanup();
  });

  test("an answer that is being spoken is cut, kept, and the model knows it was cut", async () => {
    const r = rig((req) => (said(req).includes("hello") ? { text: "read it" } : { text: "the whole answer", delayMs: LONG_MS }));
    r.send(prompt("explain", { mode: "auto" }));
    await r.when(() => r.text().includes("the"));
    r.send(prompt("hello"));
    await soon(r, () => r.text().includes("read it"));
    const sent = r.provider.requests.at(-1)!.messages;
    expect(sent.some((m) => m.role === "assistant" && m.content === "the")).toBe(true);
    expect(sent.filter((m) => m.context).map(wordsOf).join("|")).toContain("cut your answer above");
    expect(r.of("done").map((e) => e.stop)).toEqual(["end_turn"]);
    r.cleanup();
  });

  test("a message taken back before it was read is never read; an agent's is not the person's to take", async () => {
    let turns = 0;
    const s = rig((req) => (turns++ === 0 ? { calls: [{ name: "Bash", args: { command: "sleep 0.4" } }] } : { text: said(req).includes("secret plan") ? "read it" : "not seen" }));
    s.send(prompt("go", { mode: "auto" }));
    await s.when(() => s.of("tool").some((e) => e.input !== undefined));
    s.engine.handle(prompt("secret plan", { qid: "q1" }));
    s.engine.handle(prompt("stay", { qid: "q2", from: agent }));
    s.send({ cmd: "unsend", qid: "q1" });
    s.send({ cmd: "unsend", qid: "q2" });
    await s.engine.idle();
    expect(s.of("dropped")).toEqual([{ ev: "dropped", qids: ["q1"] }]);
    expect(s.text()).toBe("not seen");
    s.send({ cmd: "unsend", qid: "q1" });
    expect(s.of("dropped").length).toBe(1);
    s.cleanup();
  });

  test("waiting messages are read in the order the person gives; one read, unknown or from an agent is left where it is", async () => {
    const r = rig((req) => (said(req).includes("third") ? { text: "read all" } : { calls: [{ name: "Bash", args: { command: "sleep 0.4" } }] }));
    r.send(prompt("go", { mode: "auto" }));
    await r.when(() => r.of("tool").some((e) => e.input !== undefined));
    r.engine.handle(prompt("first", { qid: "q1" }));
    r.engine.handle(prompt("an agent's", { qid: "a1", from: agent }));
    r.engine.handle(prompt("second", { qid: "q2" }));
    r.engine.handle(prompt("third", { qid: "q3" }));
    r.send({ cmd: "queue.order", qids: ["q3", "gone", "a1", "q1", "q3"] });
    expect(r.of("queue.order")).toEqual([{ ev: "queue.order", qids: ["q3", "q2", "q1"] }]);
    await r.engine.idle();
    expect(said(r.provider.requests.at(-1)!)).toMatch(/third[\s\S]*an agent's[\s\S]*second[\s\S]*first/);
    r.cleanup();
  });

  test("messages that wait together are read together, in the order they came", async () => {
    const r = rig((req) => (said(req).includes("second") ? { text: "read both" } : said(req).includes("first") ? { calls: [{ name: "Bash", args: { command: "echo alone" } }] } : { calls: [{ name: "Bash", args: { command: "sleep 0.4" } }] }));
    r.send(prompt("go", { mode: "auto" }));
    await r.when(() => r.of("tool").some((e) => e.input !== undefined));
    r.engine.handle(prompt("first", { from: agent }));
    r.engine.handle(prompt("second", { from: agent }));
    await r.engine.idle();
    expect(r.provider.requests.length).toBe(2);
    expect(said(r.provider.requests.at(-1)!)).toMatch(/first[\s\S]*second/);
    r.cleanup();
  });
});

describe("work that can not be cut goes on by itself", () => {
  test("a helper goes on in the background and its answer comes later", async () => {
    let letGo = false;
    const r = rig((req) => {
      const words = said(req);
      if (words.includes("Helper helper1 finished")) return { text: "all told" };
      if (words.includes("count the files")) return letGo ? { text: "42 files" } : { calls: [{ name: "Bash", args: { command: node("setTimeout(() => {}, 1500)") } }] };
      return words.includes("hello") ? { text: "read it" } : { calls: [{ name: "Agent", args: { prompt: "count the files" } }] };
    });
    r.send(prompt("look", { mode: "auto" }));
    await r.when(() => r.of("tool").some((e) => e.name === "Bash" && e.input !== undefined));
    letGo = true;
    r.send(prompt("hello"));
    await soon(r, () => r.text().includes("read it"));
    expect(outputs(r).join("|")).toContain("helper helper1 goes on in the background");
    await soon(r, () => r.text().includes("all told"));
    expect(said(r.provider.requests.at(-1)!)).toContain("42 files");
    r.cleanup();
  });

  test("a slow tool that only reads is left unfinished, and is not called a stop", async () => {
    const slow: Tool = { name: "SlowRead", description: "reads", readOnly: true, parameters: { type: "object", properties: {} }, title: () => "Slow", run: (_a, ctx) => new Promise((done) => ctx.signal.addEventListener("abort", () => done("half"), { once: true })) };
    const r = rig((req) => (said(req).includes("hello") ? { text: "read it" } : { calls: [{ name: "SlowRead" }] }), { tools: [slow] });
    r.send(prompt("look", { mode: "auto" }));
    await r.when(() => r.of("tool").some((e) => e.input !== undefined));
    r.send(prompt("hello"));
    await soon(r, () => r.text().includes("read it"));
    expect(r.of("tool").findLast((e) => e.status !== "running")).toMatchObject({ outcome: "redirected", output: "[not finished: the person sent a new message first]" });
    r.cleanup();
  });

  const longCall = (extra: Partial<Tool> = {}): { tool: Tool; end(answer: string): void; stopped(): boolean } => {
    let finish = (_: string): void => {}, stopped = false;
    const tool: Tool = { name: "Publish", description: "changes something", readOnly: false, goesOn: true, parameters: { type: "object", properties: {} }, title: () => "Publish the page", run: (_a, ctx) => new Promise((done) => { finish = done; ctx.signal.addEventListener("abort", () => { stopped = true; done("[interrupted]"); }, { once: true }); }), ...extra };
    return { tool, end: (answer) => finish(answer), stopped: () => stopped };
  };

  test("a long call that changes something goes on, and its result comes later through the same framing", async () => {
    const call = longCall({ fromOutside: true });
    const r = rig((req) => (said(req).includes("work1 finished") ? { text: "all told" } : said(req).includes("hello") ? { text: "read it" } : { calls: [{ name: "Publish" }] }), { tools: [call.tool] });
    r.send(prompt("publish", { mode: "auto" }));
    await r.when(() => r.of("tool").some((e) => e.input !== undefined));
    r.send(prompt("hello"));
    await soon(r, () => r.text().includes("read it"));
    expect(r.of("tool").findLast((e) => e.status !== "running")).toMatchObject({ status: "done", outcome: "background" });
    expect(outputs(r)[0]).toStartWith("The person sent a message, so work1 (Publish the page) goes on in the background");
    expect(call.stopped()).toBe(false);
    call.end("published at last");
    await soon(r, () => r.text().includes("all told"));
    expect(said(r.provider.requests.at(-1)!)).toMatch(/text from outside[\s\S]*published at last/);
    r.cleanup();
  });

  test("what goes on is stopped by its name, and by closing", async () => {
    const call = longCall();
    const r = rig((req, n) => (n === 0 ? { calls: [{ name: "Publish" }] } : n === 1 ? { calls: [{ name: "KillShell", args: { job_id: "work1" } }] } : { text: said(req).includes("hello") ? "stopped it" : "" }), { tools: [call.tool, killShell] });
    r.send(prompt("publish", { mode: "auto" }));
    await r.when(() => r.of("tool").some((e) => e.input !== undefined));
    r.send(prompt("hello, stop that"));
    await soon(r, () => r.text().includes("stopped it"));
    expect(call.stopped()).toBe(true);
    expect(outputs(r).join("|")).toContain("work1 is stopping");
    r.cleanup();
  });

  test("a call of a device that was removed does not go on", async () => {
    const call = longCall();
    const r = rig((req) => (said(req).includes("hello") ? { text: "read it" } : { calls: [{ name: "Publish" }] }), { tools: [call.tool] });
    r.engine.handle(prompt("publish", { mode: "auto" }), "phone");
    await r.when(() => r.of("tool").some((e) => e.input !== undefined));
    r.send(prompt("hello"));
    await soon(r, () => r.text().includes("read it"));
    r.devices.remove("phone");
    expect(call.stopped()).toBe(true);
    r.cleanup();
  });

  test.skipIf(!Bun.which("python3"))("a script goes on with its calls, and a second one runs beside it", async () => {
    const r = rig((req, n) => {
      if (said(req).includes("work1 finished")) return { text: "all told" };
      if (n === 0) return { calls: [{ name: "ExecuteCode", args: { code: "from navvied_tools import *\nimport os, time\nkept = 1\nprint('it has begun')\nwhile not os.path.exists('go'): time.sleep(0.02)\nwrite('late.txt', 'made late')\nprint(read('late.txt'))" } }] };
      return said(req).includes("hello") && n === 1 ? { calls: [{ name: "ExecuteCode", args: { code: "print('beside', 'kept' in globals())" } }] } : { text: "read it" };
    }, { tools: [...defaultTools().filter((t) => t.name !== "ExecuteCode"), executeCode], toolOn: () => true });
    r.send(prompt("count", { mode: "auto" }));
    await r.when(() => r.of("tool").some((e) => e.live?.includes("has beg")));
    r.send(prompt("hello"));
    await soon(r, () => r.text().includes("read it"));
    expect(outputs(r).join("|")).toContain("beside False");
    expect(outputs(r).join("|")).toContain("the earlier script still runs");
    writeFileSync(join(r.dir, "go"), "");
    await soon(r, () => r.text().includes("all told"));
    expect(said(r.provider.requests.at(-1)!)).toContain("made late");
    r.cleanup();
  });
});

describe("a message from another agent while work is under way", () => {
  test("it does not cut an answer that is being spoken", async () => {
    const r = rig((req) => (said(req).includes("news") ? { text: "read it" } : { text: "the whole answer", delayMs: 300 }));
    r.send(prompt("explain", { mode: "auto" }));
    await r.when(() => r.text().includes("the"));
    r.engine.handle(prompt("news", { from: agent }));
    await r.engine.idle();
    expect(r.text()).toContain("the whole answer");
    expect(r.text()).toContain("read it");
    r.cleanup();
  });

  test("it is read at the next step and changes nothing of the step under way", async () => {
    const r = rig((req) => (said(req).includes("news") ? { text: "read it" } : { calls: [{ name: "Bash", args: { command: "sleep 0.6; echo one" } }, { name: "Bash", args: { command: "echo two" } }] }));
    r.send(prompt("go", { mode: "auto" }));
    await r.when(() => r.of("tool").some((e) => e.input !== undefined));
    r.engine.handle(prompt("news", { from: agent }));
    await r.engine.idle();
    expect(outputs(r).join("|")).toContain("one");
    expect(outputs(r).join("|")).toContain("two");
    expect(r.of("done").length).toBe(1);
    r.cleanup();
  });
});

describe("Stop", () => {
  test("what the model had already said stays in the conversation, and it is told that it was stopped", async () => {
    const r = rig((_req, n) => (n === 0 ? { text: "halfway through", delayMs: LONG_MS } : { text: "ok" }));
    r.send(prompt("explain", { mode: "auto" }));
    await r.when(() => r.text().includes("halfway"));
    r.send({ cmd: "cancel" });
    await r.engine.idle();
    await r.turn(prompt("go on"));
    expect(lastRequest(r)).toContain("halfway");
    expect(lastRequest(r)).toContain("The person stopped you here");
    r.cleanup();
  });

  for (const at of ["running", "done"] as const) test(`a hook does not hold it up, and a message sent right after it is answered: Stop while the command is ${at}`, async () => {
    const hooks = commandHooks({ PostToolUse: [{ matcher: "Bash", command: longCommand }] }, process.cwd(), () => "s");
    const r = rig((req) => (said(req).includes("two") ? { text: "read it" } : { calls: [{ name: "Bash", args: { command: "echo one" } }] }), { hooks });
    r.send(prompt("one", { mode: "auto" }));
    await r.when(() => r.of("tool").some((e) => e.input !== undefined && e.status === at));
    r.send(prompt("waits", { qid: "before" }));
    r.send({ cmd: "cancel" });
    r.send(prompt("two", { qid: "after" }));
    await soon(r, () => r.text().includes("read it"));
    expect(r.of("dropped").flatMap((e) => e.qids)).toEqual(["before"]);
    expect(r.of("notice").map((e) => e.msg).join()).not.toContain("hook");
    r.cleanup();
  });

  test("a tool that does not listen can not hold it up", async () => {
    const deaf: Tool = { name: "Deaf", description: "waits", readOnly: true, parameters: { type: "object", properties: {} }, title: () => "Deaf", run: () => new Promise((done) => setTimeout(() => done("late"), LONG_MS).unref()) };
    const r = rig(() => ({ calls: [{ name: "Deaf" }] }), { tools: [deaf] });
    r.send(prompt("go", { mode: "bypass" }));
    await r.when(() => r.of("tool").some((e) => e.name === "Deaf" && e.input !== undefined));
    r.send({ cmd: "cancel" });
    await soon(r, () => r.of("done").length === 1);
    expect(r.of("done")[0]!.stop).toBe("cancelled");
    r.cleanup();
  });

  test("a background command that ends later does not start the work again", async () => {
    const r = rig((req, n) => (n === 0 ? { calls: [{ name: "Bash", args: { command: node("setTimeout(() => console.log('built'), 700)"), run_in_background: true } }] } : said(req).includes("and now") ? { text: "told" } : { delayMs: LONG_MS }), { wake: true });
    r.send(prompt("build", { mode: "auto" }));
    await until(() => r.provider.requests.length === 2);
    r.send({ cmd: "cancel" });
    await r.engine.idle();
    await r.when(() => r.of("job").some((e) => JSON.stringify(e).includes("exited") || JSON.stringify(e).includes("done")));
    await Bun.sleep(100);
    expect(r.of("done").length).toBe(1);
    expect(r.provider.requests.length).toBe(2);
    await r.turn(prompt("and now?"));
    expect(JSON.stringify(r.provider.requests.at(-1))).toContain("job1");
    r.cleanup();
  });

  test("words the person had waiting are handed back as unread, and nobody works on them", async () => {
    const r = rig((_req, n) => (n === 0 ? { text: "halfway", delayMs: LONG_MS } : { text: "ok" }));
    r.send(prompt("explain", { mode: "auto" }));
    await r.when(() => r.text().includes("halfway"));
    r.send(prompt("and then this", { qid: "waits" }));
    r.send({ cmd: "cancel" });
    await r.engine.idle();
    expect(r.of("dropped")).toEqual([{ ev: "dropped", qids: ["waits"], unread: true }]);
    await r.turn(prompt("something else"));
    expect(said(r.provider.requests.at(-1)!)).not.toContain("and then this");
    r.cleanup();
  });

  test("the model is told who stopped it: an agent by its name, or that navvied was closed", async () => {
    for (const [by, words] of [[{ name: "Rio" }, "Rio stopped you here"], ["closing", "navvied was closed here"]] as const) {
      const r = rig((_req, n) => (n === 0 ? { delayMs: LONG_MS } : { text: "ok" }));
      r.send(prompt("explain", { mode: "auto" }));
      await until(() => r.provider.requests.length === 1);
      r.send({ cmd: "cancel", by });
      await r.engine.idle();
      await r.turn(prompt("go on"));
      expect(lastRequest(r)).toContain(words);
      r.cleanup();
    }
  });

  test("a helper that ends after it is kept for the next request and starts nothing", async () => {
    const r = rig((req, n) => (said(req).includes("count the files") ? { text: "42 files", delayMs: 500 } : n === 0 ? { calls: [{ name: "Agent", args: { prompt: "count the files", background: true } }] } : said(req).includes("and now") ? { text: "told" } : { delayMs: LONG_MS }));
    r.send(prompt("look", { mode: "auto" }));
    await until(() => r.provider.requests.length === 3);
    r.send({ cmd: "cancel" });
    await r.when(() => r.of("notice").some((e) => e.msg.includes("A helper finished")));
    await r.engine.idle();
    expect(r.provider.requests.length).toBe(3);
    await r.turn(prompt("and now?"));
    expect(said(r.provider.requests.at(-1)!)).toContain("42 files");
    r.cleanup();
  });

  test("a tool that had already ended waits for nothing when Stop comes later", async () => {
    const quick: Tool = { name: "Quick", description: "ends at once", readOnly: true, parameters: { type: "object", properties: {} }, title: () => "Quick", run: async () => "ok" };
    const r = rig((_req, n) => (n < 5 ? { calls: [{ name: "Quick", args: { n } }] } : { delayMs: LONG_MS }), { tools: [quick] });
    r.send(prompt("look", { mode: "auto" }));
    await until(() => r.provider.requests.length === 6);
    const timers = spyOn(globalThis, "setTimeout");
    r.send({ cmd: "cancel" });
    await r.engine.idle();
    const graces = timers.mock.calls.filter(([, ms]) => ms === 2000).length;
    timers.mockRestore();
    expect(graces).toBe(0);
    r.cleanup();
  });
});
