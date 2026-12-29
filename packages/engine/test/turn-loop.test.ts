import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EngineEvent } from "@navvied/protocol";
import { FileSessionStore } from "../src/index.ts";
import { TextRepeatWatch } from "../src/repeat-watch.ts";
import type { Message } from "../src/types.ts";
import { HOOK_MS, cleanupAll, prompt, rig, until } from "./helpers.ts";

const dirs: string[] = [];
const fresh = (): string => { const d = mkdtempSync(join(tmpdir(), "navvied-turn-")); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); return cleanupAll(); }, HOOK_MS);

const said = (events: readonly EngineEvent[]): string => events.flatMap((e) => (e.ev === "text" ? [e.text] : [])).join("");
const todo = (content: string) => ({ name: "TodoWrite", args: { todos: [{ content, status: "completed" }] } });
const LOOP = "I will check the file now and then. ".repeat(40);

describe("an answer cut by the output limit", () => {
  test("its whole tool calls run, only the broken one is left out, and the turn goes on", async () => {
    const r = rig((_req, n) => (n ? { text: "finished" } : { text: "part", calls: [todo("kept"), { name: "Bash", rawArgs: '{"command":"echo ha' }], finish: "length" }));
    const t = await r.turn(prompt("write it"));
    expect(t.some((e) => e.ev === "tool" && e.name === "TodoWrite" && e.status === "done")).toBe(true);
    expect(t.some((e) => e.ev === "tool" && e.name === "Bash" && e.status === "error" && /cut by the output limit/.test(e.output ?? ""))).toBe(true);
    expect(JSON.stringify(r.provider.requests[1]!.messages)).toContain("hit the output limit");
    expect(JSON.stringify(r.provider.requests[1]!.messages)).not.toContain("echo ha");
    expect(t.at(-1)).toEqual({ ev: "done", stop: "end_turn" });
    r.cleanup();
  });

  test("a long answer goes on for as many pieces as it needs", async () => {
    const r = rig((_req, n) => (n < 12 ? { text: `piece ${n}.`, finish: n % 2 ? "max_tokens" : "max_output_tokens" } : { text: "the end" }));
    const t = await r.turn(prompt("a long one"));
    expect(r.provider.requests.length).toBe(13);
    expect(said(t)).toContain("piece 11.");
    expect(t.at(-1)).toEqual({ ev: "done", stop: "end_turn" });
    r.cleanup();
  });

  test("a call that is cut every time, even with other words around it, ends the turn with the reason", async () => {
    const r = rig((_req, n) => ({ text: `try ${n}`, calls: [{ name: "Write", rawArgs: `{"file_path":"a.txt","content":"${n}` }], finish: "length" }));
    const t = await r.turn(prompt("write it"));
    expect(r.provider.requests.length).toBe(4);
    expect(t.some((e) => e.ev === "error" && /cut by its output limit/.test(e.msg))).toBe(true);
    expect(t.at(-1)).toEqual({ ev: "done", stop: "stuck" });
    r.cleanup();
  });
});

describe("a request the model refuses for its size", () => {
  const refusal = { fail: "This model's maximum context length is 2048 tokens", status: 400 };
  test("is made smaller until it fits, long tool results included, and the turn goes on", async () => {
    let read = false;
    const r = rig((req, _n, dir) => {
      if (!read) { read = true; writeFileSync(join(dir, "big.txt"), "a line of the big file\n".repeat(1500)); return { calls: [{ name: "Read", args: { file_path: join(dir, "big.txt") } }] }; }
      return JSON.stringify(req.messages).length > 9000 ? refusal : { text: "read it" };
    });
    const t = await r.turn(prompt("read the big file"));
    expect(said(t)).toBe("read it");
    expect(t.at(-1)).toEqual({ ev: "done", stop: "end_turn" });
    r.cleanup();
  });

  test("even when the summary of a long talk is itself too big for a small model: its oldest part is left out until it fits", async () => {
    const limit = 9000, talk = (i: number): string => Array.from({ length: 120 }, (_, k) => `${i}w${k * 7}`).join(" ");
    const r = rig((req) => (JSON.stringify(req.messages).length > limit ? refusal : { text: `answer ${talk(req.messages.length)}` }));
    const summed: number[] = [], complete = r.provider.complete.bind(r.provider);
    r.provider.complete = async (system, user, signal) => { summed.push(user.length); if (user.length > limit / 2) throw Object.assign(new Error(refusal.fail), { status: 400 }); return complete(system, user, signal); };
    for (let i = 0; i < 14; i++) {
      const t = await r.turn(prompt(`question ${i} ${talk(i + 100)}`));
      expect([i, t.at(-1)]).toEqual([i, { ev: "done", stop: "end_turn" }]);
      expect(t.some((e) => e.ev === "error")).toBe(false);
    }
    expect(summed.some((n) => n > limit / 2)).toBe(true);
    r.cleanup();
  });

  test("that nothing makes smaller ends the turn with the model's own words", async () => {
    const r = rig(() => refusal);
    const t = await r.turn(prompt("hi"));
    expect(t.some((e) => e.ev === "error" && e.msg.includes("maximum context length is 2048"))).toBe(true);
    expect(t.at(-1)).toEqual({ ev: "done", stop: "error" });
    r.cleanup();
  });
});

describe("a model that repeats itself", () => {
  test("in its answer: the repeat is cut, the model is told, and the task is finished", async () => {
    const r = rig((_req, n) => (n ? { text: "All done." } : { text: `Here is the plan. ${LOOP}` }));
    const t = await r.turn(prompt("go"));
    const sent = JSON.stringify(r.provider.requests[1]!.messages);
    expect(sent).toContain("You began repeating yourself");
    expect(sent.split("I will check the file now and then.").length - 1).toBeLessThanOrEqual(2);
    expect(said(t)).toContain("All done.");
    expect(t.some((e) => e.ev === "error")).toBe(false);
    expect(t.at(-1)).toEqual({ ev: "done", stop: "end_turn" });
    r.cleanup();
  });

  test("in its thinking: it is told to act, and the task is finished", async () => {
    const r = rig((_req, n) => (n ? { text: "All done." } : { thought: LOOP, text: "never reached" }));
    const t = await r.turn(prompt("go"));
    expect(said(t)).toBe("All done.");
    expect(t.at(-1)).toEqual({ ev: "done", stop: "end_turn" });
    r.cleanup();
  });

  test("inside a tool call: the call does not run, it is told, and the task is finished", async () => {
    const r = rig((_req, n) => (n ? { text: "All done." } : { calls: [{ name: "Write", args: { file_path: "a.txt", content: "let x = 1;\\n".repeat(900) } }] }));
    const t = await r.turn(prompt("go", { mode: "bypass" }));
    expect(existsSync(join(r.dir, "a.txt"))).toBe(false);
    expect(t.some((e) => e.ev === "tool" && e.name === "Write" && e.status === "error")).toBe(true);
    expect(JSON.stringify(r.provider.requests[1]!.messages)).toContain("The Write call was stopped");
    expect(t.at(-1)).toEqual({ ev: "done", stop: "end_turn" });
    r.cleanup();
  });

  test("with the same step: it is told the step is closed, and another step finishes the task", async () => {
    const r = rig((req) => (JSON.stringify(req.messages).includes("That step is closed") ? { text: "Done another way." } : { calls: [{ name: "TodoWrite", args: { todos: [] } }] }));
    const t = await r.turn(prompt("go"));
    expect(r.provider.requests.length).toBe(6);
    expect(said(t)).toBe("Done another way.");
    expect(t.at(-1)).toEqual({ ev: "done", stop: "end_turn" });
    r.cleanup();
  });

  test("whatever it is told: the turn ends with the reason, and a message that waits still runs", async () => {
    const r = rig((req) => (JSON.stringify(req.messages).includes("second") ? { text: "second answered" } : { text: LOOP, delayMs: 50 }));
    const t = await r.turn(prompt("go"));
    expect(r.provider.requests.length).toBe(4);
    expect(t.some((e) => e.ev === "error" && /kept repeating itself/.test(e.msg))).toBe(true);
    expect(t.at(-1)).toEqual({ ev: "done", stop: "stuck" });
    expect(said(await r.turn(prompt("second")))).toContain("second answered");
    r.cleanup();
  });
});

describe("what counts as repeated text", () => {
  const caught = (text: string, size = 7): boolean => { const w = new TextRepeatWatch(); for (let i = 0; i < text.length; i += size) if (w.see(text.slice(i, i + size))) return true; return false; };
  const items = (n: number, of: (i: number) => string): string => Array.from({ length: n }, (_, i) => of(i)).join("");

  test("the same words, a sentence whose only change is a number, one letter for ever, and a line of code for ever", () => {
    for (const size of [1, 7, 4000]) {
      expect(caught(LOOP, size)).toBe(true);
      expect(caught(items(200, (i) => `Attempt ${i}: I will check the file again. `), size)).toBe(true);
      expect(caught("!".repeat(3000), size)).toBe(true);
      expect(caught(`${Array.from({ length: 60 }, (_, i) => `part ${String.fromCharCode(97 + (i % 26))}${i > 25 ? "x" : ""} of the plan`).join(", ")}. `.repeat(8), size)).toBe(true);
      expect(caught(`\`\`\`\n${"x = x + 1\n".repeat(600)}`, size)).toBe(true);
    }
  });

  test("not a rule of dashes, a table of equal rows, a numbered list, rows of data, counted words, or a block of equal code lines", () => {
    for (const size of [1, 7, 4000]) {
      expect(caught(`Title\n${"-".repeat(400)}\nbody`, size)).toBe(false);
      expect(caught(`| a | b |\n|---|---|\n${"| 0.00 | not available in this region | none |\n".repeat(30)}`, size)).toBe(false);
      expect(caught(items(100, (i) => `${i + 1}. check file ${i}\n`), size)).toBe(false);
      expect(caught(items(800, (i) => `user${i},${i * 7},active\n`), size)).toBe(false);
      expect(caught(items(2000, (i) => `word${i} `), size)).toBe(false);
      expect(caught(`\`\`\`\n${"x = x + 1\n".repeat(80)}\`\`\`\nDone.`, size)).toBe(false);
    }
  });

  test("the text is kept up to the end of its first repeat", () => {
    const w = new TextRepeatWatch(), text = `Start. ${LOOP}`;
    let fed = "";
    for (const c of text) { fed += c; if (w.see(c)) break; }
    expect(w.kept(fed)).toMatch(/^Start\. I will check the file now and then\.?$/);
  });
});

describe("what is on disk when the program closes", () => {
  const log = (dir: string, id: string): string => (existsSync(join(dir, `${id}.jsonl`)) ? readFileSync(join(dir, `${id}.jsonl`), "utf8") : "");

  test("the person's message, while the first answer is still being written", async () => {
    const dir = fresh(), r = rig(() => ({ text: "hello world", delayMs: 30_000 }), { store: new FileSessionStore(dir) });
    r.engine.handle(prompt("my important request"));
    await until(() => r.events.some((e) => e.ev === "text"));
    expect(log(dir, r.engine.sessionId)).toContain("my important request");
    r.cleanup();
  });

  test("a step that is running, so the model is told it may have run and does not repeat it blindly", async () => {
    const dir = fresh(), r = rig(() => ({ calls: [{ name: "Bash", args: { command: "sleep 30" } }] }), { store: new FileSessionStore(dir) });
    r.engine.handle(prompt("run it", { mode: "bypass" }));
    await until(() => r.events.some((e) => e.ev === "tool" && e.name === "Bash" && e.status === "running" && e.progress === undefined));
    const after = new FileSessionStore(dir).load(r.engine.sessionId)!;
    expect(after.at(-1)?.role).toBe("tool");
    expect(String(after.at(-1)?.content)).toContain("may or may not have run");
    r.cleanup();
  });

  test("everything said, after a save that failed half-way", () => {
    const dir = fresh(), store = new FileSessionStore(dir), path = join(dir, "c.jsonl"), messages: Message[] = [{ role: "user", content: "a" }];
    store.save("c", messages);
    writeFileSync(path, `${readFileSync(path, "utf8")}{"add":[{"role":"assis`);
    chmodSync(path, 0o400);
    messages.push({ role: "assistant", content: "b" });
    expect(() => store.save("c", messages)).toThrow();
    chmodSync(path, 0o600);
    messages.push({ role: "user", content: "c" });
    store.save("c", messages);
    messages.push({ role: "assistant", content: "d" });
    store.save("c", messages);
    expect(new FileSessionStore(dir).load("c")).toEqual(messages);
  });
});
