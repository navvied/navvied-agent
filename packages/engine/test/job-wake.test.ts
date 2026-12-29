import { afterAll, describe, expect, test } from "bun:test";
import type { ModelRequest } from "../src/types.ts";
import { MemorySessionStore, historyOf } from "../src/store.ts";
import { HOOK_MS, cleanupAll, prompt, rig, until, wait, type Step, toldTo } from "./helpers.ts";

afterAll(cleanupAll, HOOK_MS);
const node = (code: string): string => `${JSON.stringify(process.execPath.replaceAll("\\", "/"))} -e ${JSON.stringify(code)}`;
const lastUser = (req: ModelRequest): string => { const m = [...req.messages].reverse().find((x) => x.role === "user"); return typeof m?.content === "string" ? m.content : (m?.content ?? []).map((p) => (p.type === "text" ? p.text : "")).join(""); };
const woken = (r: ReturnType<typeof rig>): string[] => (r.provider.requests.at(-1)?.messages ?? []).filter((m) => m.context && typeof m.content === "string" && m.content.startsWith("[job")).map((m) => String(m.content));

const starts = (command: string, extra: Record<string, unknown> = {}) => (req: ModelRequest, n: number): Step => {
  if (req.messages.at(-1)?.role === "tool") return { text: "started" };
  return n === 2 ? { text: "saw it" } : n === 0 ? { calls: [{ name: "Bash", args: { command, run_in_background: true, ...extra } }] } : { text: "ok" };
};

describe("a command that ended wakes an idle conversation", () => {
  test("work that goes on by itself is not cut off after a number of turns", async () => {
    const LAST = 15;
    const r = rig((req, n) => (req.messages.at(-1)?.role === "tool" ? { text: "started" } : n > LAST * 2 ? { text: "all done" } : { calls: [{ name: "Bash", args: { command: `echo part ${"x".repeat(n)}`, run_in_background: true } }] }), { wake: true, wakeGapMs: 0 });
    await r.turn(prompt("go", { mode: "auto" }));
    await r.when(() => r.text().includes("all done"));
    expect(woken(r).length).toBeGreaterThanOrEqual(LAST);
    r.cleanup();
  }, 30_000);

  test("news that says the same again comes ever later, and as before once the person writes", async () => {
    const GAP_MS = 40;
    const r = rig((req) => (req.messages.at(-1)?.role === "tool" ? { text: "started" } : { calls: [{ name: "Bash", args: { command: "echo still waiting", run_in_background: true } }] }), { wake: true, wakeGapMs: GAP_MS });
    const at: number[] = [];
    await r.turn(prompt("go", { mode: "auto" }));
    for (let n = 1; n <= 6; n++) { await r.when(() => woken(r).length >= n); at.push(performance.now()); }
    const pauses = at.slice(1).map((t, i) => t - at[i]!);
    expect(pauses.at(-1)!).toBeGreaterThan(GAP_MS * 2 ** 4);
    expect(pauses.at(-1)!).toBeGreaterThan(pauses[1]!);
    r.cleanup();
  }, 30_000);

  test("the model is told what finished, with the end of its output, without anybody typing", async () => {
    const r = rig(starts(node("setTimeout(() => console.log('build ok'), 300)")), { wake: true });
    await r.turn(prompt("build it", { mode: "auto" }));
    await r.when(() => r.of("done").length === 2);
    const [note] = woken(r);
    expect(note).toMatch(/^\[job1 finished: exit 0, \d\.\d s; BashOutput job1 for the rest\]\nbuild ok$/);
    expect(lastUser(r.provider.requests.at(-1)!)).toBe(note!);
    expect(r.text()).toContain("saw it");
    expect(JSON.stringify(r.provider.requests.at(-1)!.messages).split("[job1 finished")).toHaveLength(2);
    r.cleanup();
  }, 20_000);

  test("nobody wrote it, so no window and no saved conversation shows it as a message, and the step to undo keeps the person's words", async () => {
    const store = new MemorySessionStore(), begun: string[] = [];
    const checkpoints = { begin: (label: string) => { begun.push(label); return undefined; } };
    const r = rig(starts(node("setTimeout(() => console.log('build ok'), 200)")), { wake: true, store, sessionId: "w1", checkpoints: checkpoints as never });
    await r.turn(prompt("build it", { mode: "auto", qid: "q1" }));
    await r.when(() => r.of("done").length === 2);
    expect(r.of("user").map((e) => e.text)).toEqual(["build it"]);
    expect(r.of("taken").map((e) => e.woke)).toEqual([undefined, true]);
    expect(historyOf(store.load("w1")!).filter((i) => i.k === "user").map((i) => i.text)).toEqual(["build it"]);
    expect([...new Set(begun)]).toEqual(["build it"]);
    r.cleanup();
  }, 20_000);

  test("a command the agent stopped itself is no news to it", async () => {
    const r = rig((req, n) => n === 0 ? { calls: [{ name: "Bash", args: { command: node("setInterval(() => {}, 1000)"), run_in_background: true } }] } : n === 1 ? { calls: [{ name: "KillShell", args: { job_id: "job1" } }] } : { text: "stopped it" }, { wake: true, wakeGapMs: 1 });
    await r.turn(prompt("start it and stop it", { mode: "auto" }));
    await r.when(() => r.of("job").some((e) => e.id === "job1" && e.status === "stopped"));
    await wait(700);
    expect(r.of("done").length).toBe(1);
    await r.turn(prompt("and now?", { mode: "auto" }));
    expect(toldTo(r.provider.requests.at(-1)!)).not.toContain("[job1 stopped");
    r.cleanup();
  }, 20_000);

  test("a host that did not ask for it gets the news with the next message, as before", async () => {
    const r = rig(starts(node("console.log('x')")));
    await r.turn(prompt("go", { mode: "auto" }));
    await wait(700);
    expect(r.of("done").length).toBe(1);
    expect(woken(r)).toEqual([]);
    await r.turn(prompt("and now?", { mode: "auto" }));
    expect(toldTo(r.provider.requests.at(-1)!)).toContain("[job1 finished");
    r.cleanup();
  }, 20_000);

  test("while a turn is running the news joins that turn and starts no other", async () => {
    let calls = 0;
    const r = rig((req, n) => {
      if (req.messages.at(-1)?.role === "tool") { calls++; return calls === 1 ? { calls: [{ name: "Bash", args: { command: "sleep 0.8" } }] } : { text: "all done" }; }
      return n === 0 ? { calls: [{ name: "Bash", args: { command: node("console.log('quick')"), run_in_background: true } }] } : { text: "ok" };
    }, { wake: true });
    await r.turn(prompt("go", { mode: "auto" }));
    await wait(500);
    expect(r.of("done").length).toBe(1);
    expect(woken(r)).toEqual([]);
    expect(toldTo(r.provider.requests.at(-1)!)).toContain("[job1 finished: exit 0");
    r.cleanup();
  }, 20_000);

  test("a job started with notify off does not wake it", async () => {
    const r = rig(starts(node("console.log('quiet')"), { notify: "off" }), { wake: true });
    const out = await r.turn(prompt("go", { mode: "auto" }));
    await wait(700);
    expect(woken(r)).toEqual([]);
    expect(r.of("done").length).toBe(1);
    expect(JSON.stringify(out)).toContain("It will not wake you");
    r.cleanup();
  }, 20_000);

  test("a turn that was cancelled is not followed by a wake: the news waits for the person", async () => {
    const r = rig((req, n) => (req.messages.at(-1)?.role === "tool" ? { text: "x", delayMs: 5000 } : n === 0 ? { calls: [{ name: "Bash", args: { command: node("console.log('quick')"), run_in_background: true } }] } : { text: "ok" }), { wake: true });
    r.send(prompt("go", { mode: "auto" }));
    await until(() => r.provider.requests.length >= 2, 15_000);
    await r.when(() => r.of("job").some((e) => e.id === "job1" && e.status === "done"));
    r.send({ cmd: "cancel" });
    await r.engine.idle();
    await wait(300);
    expect(woken(r)).toEqual([]);
    await r.turn(prompt("again", { mode: "auto" }));
    expect(toldTo(r.provider.requests.at(-1)!)).toContain("[job1 finished: exit 0");
    r.cleanup();
  }, 20_000);

  test("two jobs that end together wake it twice, not within the gap", async () => {
    const r = rig((req, n) => {
      if (req.messages.at(-1)?.role === "tool") return { text: "started" };
      if (lastUser(req).startsWith("[job")) return { text: "saw it" };
      return n === 0 ? { calls: [{ name: "Bash", args: { command: node("setTimeout(() => console.log('a'), 200)"), run_in_background: true } }, { name: "Bash", args: { command: node("setTimeout(() => console.log('b'), 260)"), run_in_background: true } }] } : { text: "ok" };
    }, { wake: true, wakeGapMs: 700 });
    await r.turn(prompt("go", { mode: "auto" }));
    await r.when(() => woken(r).length === 1);
    await wait(250);
    expect(woken(r).length).toBe(1);
    await r.when(() => woken(r).length === 2);
    expect(woken(r).map((t) => /^\[(job\d)/.exec(t)![1]).sort()).toEqual(["job1", "job2"]);
    r.cleanup();
  }, 20_000);
});

describe("a line the model asked to be told about", () => {
  test("wakes it for as long as the job prints it, lines that came together are told together, and the end wakes it once", async () => {
    const LINES = 6;
    const lines = `let n = 0; const t = setInterval(() => { console.log('ready ' + (++n)); if (n === ${LINES}) { clearInterval(t); setTimeout(() => {}, 700); } }, 250);`;
    const r = rig(starts(node(lines), { notify: "ready" }), { wake: true, wakeGapMs: 1 });
    await r.turn(prompt("go", { mode: "auto" }));
    await r.when(() => woken(r).some((t) => t.includes("finished")));
    const notes = woken(r), printed = notes.filter((t) => t.includes('[job1 printed "ready'));
    expect(printed.length).toBeGreaterThan(3);
    expect(printed.reduce((sum, t) => sum + Number(/the last of (\d+) such lines/.exec(t)?.[1] ?? 1), 0)).toBe(LINES);
    expect(printed.at(-1)).toContain(`ready ${LINES}`);
    expect(notes.filter((t) => t.includes("finished: exit 0")).length).toBe(1);
    r.cleanup();
  }, 20_000);

  test("what it matches is the line, whatever its case, and a line cut between two reads is still found", async () => {
    const r = rig(starts(node("process.stdout.write('Listen'); setTimeout(() => { process.stdout.write('ing on 8080\\n'); setTimeout(() => {}, 400); }, 250)"), { notify: "listening on" }), { wake: true, wakeGapMs: 0 });
    await r.turn(prompt("go", { mode: "auto" }));
    await r.when(() => woken(r).some((t) => t.startsWith("[job1 printed")));
    expect(woken(r)[0]).toContain('"Listening on 8080"');
    r.cleanup();
  }, 20_000);
});

describe("the person writing again", () => {
  test("a person's message is a prompt like any other and ends what was waiting for the gap", async () => {
    const r = rig(starts(node("setTimeout(() => console.log('late'), 400)")), { wake: true });
    await r.turn(prompt("go", { mode: "auto" }));
    await r.when(() => r.of("done").length === 2);
    await r.turn(prompt("thanks", { mode: "auto", qid: "q-thanks" }));
    expect(r.of("user").map((u) => u.text)).toContain("thanks");
    r.cleanup();
  }, 20_000);
});
