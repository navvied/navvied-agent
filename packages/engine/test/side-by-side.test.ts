import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";
import { ChatCompletionsProvider, MessagesApiProvider, ResponsesApiProvider, type Provider, type ToolCall } from "../src/index.ts";
import { mayRunBeside, mayStartEarly } from "../src/side-by-side.ts";
import { askAgentTool } from "../src/tools/ask-agent.ts";
import { defaultTools } from "../src/tools/index.ts";
import { togetherBudget, withinTogether } from "../src/tools/util.ts";
import { cleanupAll, prompt, rig, type Step } from "./helpers.ts";

const dirs: string[] = [];
const tmp = (): string => { const d = realpathSync(mkdtempSync(join(tmpdir(), "navvied-beside-"))); dirs.push(d); return d; };
afterAll(hook("side by side removes what it made", async () => { await cleanupAll(); await removeTrees(dirs); }), HOOK_MS);
const tools = [...defaultTools(), askAgentTool(["helper"])];
const call = (name: string, args: unknown = {}): ToolCall => ({ id: name, name, arguments: JSON.stringify(args) });
const gate = (): { open: () => void; opened: Promise<void> } => { let open = (): void => {}; const opened = new Promise<void>((r) => { open = r; }); return { open, opened }; };

describe("which calls stand beside others", () => {
  const sorted = (c: ToolCall): string => (mayStartEarly(c, tools) ? "early" : mayRunBeside(c, tools) ? "beside" : "alone");
  test("it is the call that counts: looking starts early, work of its own runs beside, a change runs alone", () => {
    const cases: [ToolCall, string][] = [
      [call("Read", { file_path: "a" }), "early"], [call("Grep", { pattern: "a" }), "early"],
      [call("Bash", { command: "git log -3 && ls -la" }), "early"], [call("Bash", { command: "cat a | wc -l" }), "early"],
      [call("Bash", { command: "npm test" }), "alone"], [call("Bash", { command: "cd web" }), "alone"], [call("Bash", { command: "ls > list.txt" }), "alone"],
      [call("Bash", { command: "ls", run_in_background: true }), "alone"], [call("Bash", {}), "alone"],
      [call("AskAgent", { agent: "helper", message: "x" }), "beside"], [call("MakeImage", { prompt: "x" }), "beside"],
      [call("TodoWrite", { todos: [] }), "beside"], [call("AskUser", {}), "beside"],
      [call("Write", { file_path: "a", content: "" }), "alone"], [call("Edit", { file_path: "a" }), "alone"], [call("NoSuchTool"), "alone"],
    ];
    const known = cases.filter(([c]) => c.name === "NoSuchTool" || tools.some((t) => t.name === c.name));
    expect(known.length).toBeGreaterThanOrEqual(15);
    expect(known.map(([c]) => `${c.arguments} ${sorted(c)}`)).toEqual(known.map(([c, want]) => `${c.arguments} ${want}`));
  });
});

describe("a call that only looks", () => {
  test("is done while the model still writes, and is not run again", async () => {
    const d = tmp(), end = gate();
    writeFileSync(join(d, "a.txt"), "words of a\n");
    const r = rig((_req, n) => (n === 0 ? { calls: [{ name: "Read", args: { file_path: join(d, "a.txt") } }], hold: end.opened } : { text: "done" }), { cwd: d });
    const turn = r.turn(prompt("read it", { mode: "bypass" }));
    await r.when(() => r.of("tool").some((e) => e.status === "done"));
    expect(r.provider.requests).toHaveLength(1);
    end.open();
    await turn;
    expect(r.of("tool").filter((e) => e.status === "done")).toHaveLength(1);
    expect(String(r.provider.requests[1]!.messages.findLast((m) => m.role === "tool")?.content)).toContain("words of a");
  });

  test("waits when a change stands before it, so it sees the change", async () => {
    const d = tmp(), end = gate(), file = join(d, "a.txt");
    writeFileSync(file, "old\n");
    const r = rig((_req, n) => (n === 0 ? { calls: [{ name: "Bash", args: { command: "echo new > a.txt" } }, { name: "Read", args: { file_path: file } }], hold: end.opened } : { text: "done" }), { cwd: d });
    const turn = r.turn(prompt("change it", { mode: "bypass" }));
    await r.when(() => r.of("tool").filter((e) => e.status === "running").length >= 2);
    expect([readFileSync(file, "utf8"), r.of("tool").filter((e) => e.status === "done").length]).toEqual(["old\n", 0]);
    end.open();
    await turn;
    expect(r.provider.requests[1]!.messages.filter((m) => m.role === "tool").map((m) => String(m.content)).join("\n")).toContain("1\tnew");
  });

  test.skipIf(process.platform === "win32")("is stopped when the answer is dropped, and leaves no step open", async () => {
    const d = tmp(), never = gate();
    execMkfifo(join(d, "pipe"));
    const r = rig((_req, n): Step => (n === 0 ? { calls: [{ name: "Bash", args: { command: "cat pipe" }, id: "c1" }], hold: never.opened } : { text: "answered" }), { cwd: d });
    const turn = r.turn(prompt("look", { mode: "bypass" }));
    await r.when(() => r.of("tool").some((e) => e.id === "c1" && e.input !== undefined));
    r.send({ cmd: "cancel" });
    await turn;
    expect(r.of("tool").filter((e) => e.id === "c1").at(-1)!.status).toBe("error");
    expect(JSON.stringify(r.provider.requests)).not.toContain("tool_call");
  });
});

describe("the results of one answer", () => {
  const text = (length: number): string => "x".repeat(length);
  test("share the budget: the longest are cut to the same length, a short one never", () => {
    const shown = withinTogether([{ tool: "Bash", text: text(500) }, { tool: "Bash", text: text(30_000) }, { tool: "Bash", text: text(20_000) }], 16_500);
    expect(shown[0]).toBe(text(500));
    expect(shown[1]!.length).toBeLessThan(8_400);
    expect(shown[2]!.length).toBeLessThan(8_400);
    expect(withinTogether([{ tool: "Bash", text: text(9_000) }], 16_000)).toEqual([text(9_000)]);
    expect(withinTogether([{ tool: "Edit", text: text(1_900) }], 0)).toEqual([text(1_900)]);
    expect([togetherBudget(8_000), togetherBudget(32_000), togetherBudget(1_000_000)]).toEqual([12_000, 32_000, 200_000]);
  });

  test("eight long files read at once leave a small window room to work, and each says where to go on", async () => {
    const d = tmp(), names = Array.from({ length: 8 }, (_, i) => join(d, `f${i}.txt`));
    for (const n of names) writeFileSync(n, Array.from({ length: 2_000 }, (_, i) => `line ${i} of a long file`).join("\n"));
    const r = rig((_req, n) => (n === 0 ? { calls: names.map((file_path) => ({ name: "Read", args: { file_path } })) } : { text: "done" }), { cwd: d, window: 32_000 });
    await r.turn(prompt("read all", { mode: "bypass" }));
    const results = r.provider.requests[1]!.messages.filter((m) => m.role === "tool").map((m) => String(m.content));
    expect(results).toHaveLength(8);
    expect(results.join("").length).toBeLessThan(34_000);
    for (const result of results) expect(result).toMatch(/go on with offset \d+\]/);
    expect(r.provider.summaries).toEqual([]);
  });
});

describe("every way of asking a model says when a call is written", () => {
  const sse = (events: unknown[]): string => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
  const args = '{"file_path":"a"}';
  const chat = (delta: unknown, finish_reason: string | null = null) => ({ choices: [{ delta, finish_reason }] });
  const kinds: [string, (url: string) => Provider, unknown[]][] = [
    ["chat", (baseUrl) => new ChatCompletionsProvider({ baseUrl, model: "m" }), [
      chat({ tool_calls: [{ index: 0, id: "one", function: { name: "Read", arguments: args } }] }),
      chat({ tool_calls: [{ index: 1, id: "two", function: { name: "Read", arguments: args } }] }), chat({}, "tool_calls"),
    ]],
    ["messages", (baseUrl) => new MessagesApiProvider({ baseUrl, model: "m" }), [
      { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "one", name: "Read" } }, { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: args } }, { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "two", name: "Read" } }, { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: args } },
    ]],
    ["responses", (baseUrl) => new ResponsesApiProvider({ baseUrl, model: "m" }), [
      { type: "response.output_item.added", item: { type: "function_call", id: "i1", call_id: "one", name: "Read" } }, { type: "response.output_item.done", item: { type: "function_call", id: "i1", call_id: "one", arguments: args } },
      { type: "response.output_item.added", item: { type: "function_call", id: "i2", call_id: "two", name: "Read" } },
    ]],
  ];
  for (const [name, made, events] of kinds) test(name, async () => {
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(sse(events), { headers: { "content-type": "text/event-stream" } }) });
    const written: string[] = [];
    try {
      await made(`http://127.0.0.1:${server.port}/v1`).stream({ system: "", messages: [{ role: "user", content: "x" }], tools: [] }, new AbortController().signal, { text() {}, thought() {}, toolStarted: (id) => { written.push(`started ${id}`); }, toolWritten: (c) => { written.push(`written ${c.id} ${c.arguments}`); } });
    } finally { await server.stop(true); }
    expect(written.filter((w) => w.includes("one"))).toEqual(["started one", `written one ${args}`]);
  });
});

function execMkfifo(path: string): void { expect(Bun.spawnSync(["mkfifo", path]).exitCode).toBe(0); }
