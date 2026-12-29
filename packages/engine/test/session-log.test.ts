import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileSessionStore } from "../src/index.ts";
import { OUTCOME_UNKNOWN } from "../src/stop-words.ts";
import type { Message } from "../src/types.ts";
import { HOOK_MS, cleanupAll, prompt, rig } from "./helpers.ts";

const dirs: string[] = [];
const fresh = (): string => { const d = mkdtempSync(join(tmpdir(), "navvied-log-")); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); return cleanupAll(); }, HOOK_MS);
const lines = (dir: string, id: string): string[] => readFileSync(join(dir, `${id}.jsonl`), "utf8").trim().split("\n");

describe("the conversation log", () => {
  test("each save appends only what changed, and reading it back gives the same messages", () => {
    const dir = fresh(), store = new FileSessionStore(dir), messages: Message[] = [{ role: "user", content: "hi" }];
    store.save("c1", messages);
    messages.push({ role: "assistant", content: "hello" });
    store.save("c1", messages);
    messages.push({ role: "user", content: "next" }, { role: "assistant", content: "done" });
    store.save("c1", messages);
    store.save("c1", messages);
    expect(lines(dir, "c1")).toHaveLength(3);
    expect(JSON.parse(lines(dir, "c1")[2]!)).toEqual({ add: [{ role: "user", content: "next" }, { role: "assistant", content: "done" }] });
    expect(new FileSessionStore(dir).load("c1")).toEqual(messages);
  });

  test("a message changed in place near the end is written again from it; a replaced history is written whole", () => {
    const dir = fresh(), store = new FileSessionStore(dir), tool: Message = { role: "tool", toolCallId: "t1", content: "out" };
    const messages: Message[] = [{ role: "user", content: "a" }, { role: "assistant", content: "", toolCalls: [{ id: "t1", name: "Read", arguments: "{}" }] }, tool];
    store.save("c2", messages);
    tool.content = "out\n[a note]";
    store.save("c2", messages);
    expect(JSON.parse(lines(dir, "c2")[1]!)).toEqual({ from: 2, add: [{ role: "tool", toolCallId: "t1", content: "out\n[a note]" }] });
    store.save("c2", [{ role: "user", content: "summary", summary: true }]);
    expect(lines(dir, "c2")).toHaveLength(1);
    expect(new FileSessionStore(dir).load("c2")).toEqual([{ role: "user", content: "summary", summary: true }]);
  });

  test("a line cut by a crash is left out; tool calls left without an answer are answered so the model can go on", () => {
    const dir = fresh(), store = new FileSessionStore(dir);
    store.save("c3", [{ role: "user", content: "run it" }]);
    store.save("c3", [{ role: "user", content: "run it" }, { role: "assistant", content: "", toolCalls: [{ id: "b1", name: "Bash", arguments: "{}" }] }]);
    appendFileSync(join(dir, "c3.jsonl"), '{"add":[{"role":"tool","toolCa');
    expect(new FileSessionStore(dir).load("c3")).toEqual([
      { role: "user", content: "run it" },
      { role: "assistant", content: "", toolCalls: [{ id: "b1", name: "Bash", arguments: "{}" }] },
      { role: "tool", toolCallId: "b1", content: OUTCOME_UNKNOWN },
    ]);
  });

  test("a conversation saved by an earlier release is read, and the first save moves it to the log", () => {
    const dir = fresh();
    writeFileSync(join(dir, "old.json"), JSON.stringify({ version: 1, messages: [{ role: "user", content: "from before" }], state: { outsideSeen: true } }));
    const store = new FileSessionStore(dir);
    expect(store.load("old")).toEqual([{ role: "user", content: "from before" }]);
    expect(store.state("old")).toEqual({ outsideSeen: true });
    expect(store.list().map((s) => s.id)).toEqual(["old"]);
    store.save("old", [{ role: "user", content: "from before" }, { role: "assistant", content: "now" }]);
    expect(existsSync(join(dir, "old.json"))).toBe(false);
    expect(new FileSessionStore(dir).state("old")).toEqual({ outsideSeen: true });
    store.remove("old");
    expect(store.has("old")).toBe(false);
  });

  test("the file stays the size of what was said: a long conversation does not rewrite its history on every save", () => {
    const dir = fresh(), store = new FileSessionStore(dir), messages: Message[] = [];
    for (let i = 0; i < 150; i++) { messages.push({ role: "user", content: `message ${i} ${"x".repeat(200)}` }); store.save("c4", messages); }
    expect(statSync(join(dir, "c4.jsonl")).size).toBeLessThan(150 * 260);
    expect(new FileSessionStore(dir).load("c4")).toHaveLength(150);
  });
});

describe("a turn cut by the program closing", () => {
  test("every step is on disk before the turn ends, and opening the conversation again says it stopped part-way", async () => {
    const dir = fresh();
    const r = rig((req) => (req.messages.at(-1)?.role === "tool" ? { text: "done", delayMs: 5_000 } : { calls: [{ name: "TodoWrite", args: { todos: [{ content: "a", status: "pending" }] } }] }), { store: new FileSessionStore(dir) });
    r.engine.handle(prompt("work"));
    const id = r.engine.sessionId;
    await new Promise((res) => { const t = setInterval(() => { if (existsSync(join(dir, `${id}.jsonl`)) && readFileSync(join(dir, `${id}.jsonl`), "utf8").includes('"role":"tool"')) { clearInterval(t); res(undefined); } }, 20); });
    const store = new FileSessionStore(dir);
    expect(store.state(id)).toEqual({ turnOpen: true });
    const again = rig(() => ({ text: "ok" }), { store, sessionId: id });
    expect(again.of("notice").map((e) => e.msg)).toContain("This conversation stopped part-way (the program closed before the turn ended). Send a message to go on.");
    r.cleanup();
    again.cleanup();
  });
});
