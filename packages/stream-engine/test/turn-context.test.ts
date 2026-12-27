import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INSTRUCTION_FILES, NOTES_BUDGET, PROJECT_MEMORY, SMALL_NOTES_BUDGET, SMALL_WINDOW, keep, loadInstructions, memoryText, type MemoryPaths } from "@navvied/engine";
import type { EngineEvent } from "@navvied/protocol";
import { CodexEngine, StreamEngine, type TurnSource } from "../src/index.ts";
import { TestDevices } from "../../engine/test/test-devices.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const FAKE = join(import.meta.dir, "fake-agent.ts");
const dirs: string[] = [];
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), "navvied-turn-")); dirs.push(d); return d; };
afterAll(hook("turn-context removes what it made", async () => { await removeTrees(dirs); }), HOOK_MS);

const today = { today: "2026-12-24", origin: "user" as const };
const prompt = (text: string) => ({ cmd: "prompt" as const, text });

function project() {
  const cwd = temp(), home = temp();
  mkdirSync(join(cwd, ".git"));
  const memory: MemoryPaths = { project: join(cwd, PROJECT_MEMORY) };
  const asked: { userText: string; touched: readonly string[]; small: boolean }[] = [];
  const source: TurnSource = async (request) => {
    asked.push(request);
    return { instructions: loadInstructions(cwd, undefined, undefined, INSTRUCTION_FILES, request.touched, [], home), notes: memoryText(memory, request.userText, undefined, request.small, request.touched) };
  };
  return { cwd, memory, source, asked };
}

function claude(p: ReturnType<typeof project>, window = 100_000) {
  const inputs = join(temp(), "inputs.log");
  const engine = new StreamEngine({ command: "bun", args: [FAKE], cwd: p.cwd, window, originBook: new TestDevices().book, emit: () => undefined, heartbeatMs: 0, env: { FAKE_INPUT_LOG: inputs }, context: p.source });
  const turn = async (text: string): Promise<void> => { engine.handle(prompt(text)); await engine.idle(); };
  const received = (): string[][] => (existsSync(inputs) ? readFileSync(inputs, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]) : []);
  return { engine, turn, received };
}

const CODEX = `
const fs = require("fs");
const prompt = fs.readFileSync(0, "utf8");
fs.appendFileSync(process.env.PROMPT_LOG, JSON.stringify(prompt) + "\\n");
const out = (o) => console.log(JSON.stringify(o));
const thread = process.argv.includes("resume") ? process.argv[process.argv.indexOf("resume") + 1] : "T-1";
out({ type: "thread.started", thread_id: thread });
const asked = prompt.trim().split("\\n").pop();
const change = /^change file: (\\S+)$/.exec(asked);
if (change) out({ type: "item.completed", item: { id: "f1", type: "file_change", status: "completed", changes: [{ path: change[1], kind: "update" }] } });
out({ type: "item.completed", item: { id: "m", type: "agent_message", text: "ok" } });
out({ type: "turn.completed", usage: { input_tokens: 10, output_tokens: 2 } });
`;

function codex(p: ReturnType<typeof project>, extra: { persona?: string } = {}) {
  const script = join(p.cwd, "fake-codex.js"), prompts = join(p.cwd, "prompts.log");
  writeFileSync(script, CODEX);
  const events: EngineEvent[] = [];
  const engine = new CodexEngine({ command: process.execPath, args: [script], cwd: p.cwd, window: 200_000, originBook: new TestDevices().book, emit: (e) => events.push(e), env: { PROMPT_LOG: prompts }, context: p.source, ...extra });
  const turn = async (text: string): Promise<void> => { engine.handle(prompt(text)); await engine.idle(); };
  const received = (): string[] => readFileSync(prompts, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string);
  return { engine, turn, received, events };
}

describe("a program that is the model gets navvied's memory and instructions every turn", () => {
  test("a record saved in turn 1 is in what the program is given in turn 2", async () => {
    const p = project();
    const r = claude(p);
    await r.turn("hello");
    expect(r.received()[0]!.join("\n")).not.toContain("Deploys go through the blue slot");
    keep(p.memory, { action: "add", scope: "project", text: "Deploys go through the blue slot" }, today);
    await r.turn("how do deploys work");
    const second = r.received()[1]!;
    expect(second.at(-1)).toBe("how do deploys work");
    expect(second.slice(0, -1).join("\n")).toContain("Deploys go through the blue slot");
    r.engine.close();
  });

  test("a subfolder NAVVIED.md and a paths rule for a file the program read in turn 1 are in turn 2", async () => {
    const p = project();
    writeFileSync(join(p.cwd, "NAVVIED.md"), "Root rule: answer briefly.");
    mkdirSync(join(p.cwd, "pkg"));
    writeFileSync(join(p.cwd, "pkg", "NAVVIED.md"), "Package rule: tabs only.");
    writeFileSync(join(p.cwd, "pkg", "a.ts"), "export {};");
    mkdirSync(join(p.cwd, ".navvied", "rules"), { recursive: true });
    writeFileSync(join(p.cwd, ".navvied", "rules", "ts.md"), "---\npaths:\n  - \"pkg/**/*.ts\"\n---\nTypeScript rule: strict types.");
    const r = claude(p);
    await r.turn("read file: pkg/a.ts");
    const first = r.received()[0]!.join("\n");
    expect(first).toContain("Root rule: answer briefly.");
    expect(first).not.toContain("Package rule: tabs only.");
    expect(first).not.toContain("TypeScript rule: strict types.");
    await r.turn("go on");
    const second = r.received()[1]!.join("\n");
    expect(second).toContain("Package rule: tabs only.");
    expect(second).toContain("TypeScript rule: strict types.");
    expect(p.asked[1]!.touched).toEqual([join(p.cwd, "pkg", "a.ts")]);
    r.engine.close();
  });

  test("ranking picks the record that fits the request, within the budget, and a small window gets the smaller budget", async () => {
    const p = project();
    for (let i = 1; i <= 12; i++) keep(p.memory, { action: "add", scope: "project", text: `Note ${i} about topic${i} and widgets ${"filler ".repeat(30)}` }, today);
    const big = claude(p);
    await big.turn("tell me about topic3");
    const notes = big.received()[0]!.slice(0, -1).join("\n");
    expect(notes).toContain("Note 3 about topic3");
    expect(notes).not.toContain("Note 1 about topic1 ");
    const kept = notes.split("\n").filter((l) => l.startsWith("- ")).join("\n");
    expect(kept.length).toBeLessThanOrEqual(NOTES_BUDGET);
    big.engine.close();
    const small = claude(p, SMALL_WINDOW);
    await small.turn("tell me about topic3");
    expect(p.asked.at(-1)!.small).toBe(true);
    const few = small.received()[0]!.slice(0, -1).join("\n");
    expect(few).toContain("Note 3 about topic3");
    expect(few.split("\n").filter((l) => l.startsWith("- ")).join("\n").length).toBeLessThanOrEqual(SMALL_NOTES_BUDGET);
    small.engine.close();
  });

  test("what the program already has is not sent again, and after it compacts its conversation everything is sent again", async () => {
    const p = project();
    writeFileSync(join(p.cwd, "NAVVIED.md"), "Root rule: answer briefly.");
    const r = claude(p);
    await r.turn("hello");
    await r.turn("again");
    expect(r.received()[1]).toEqual(["again"]);
    await r.turn("squeeze");
    await r.turn("after");
    expect(r.received()[3]!.join("\n")).toContain("Root rule: answer briefly.");
    r.engine.close();
  });

  test("a program run once per message is given the layers and the records in every message, not only the first, and a file it changed brings its folder's NAVVIED.md", async () => {
    const p = project();
    mkdirSync(join(p.cwd, "pkg"));
    writeFileSync(join(p.cwd, "pkg", "NAVVIED.md"), "Package rule: tabs only.");
    const r = codex(p, { persona: "You are navvied." });
    await r.turn("change file: pkg/b.ts");
    keep(p.memory, { action: "add", scope: "project", text: "Deploys go through the blue slot" }, today);
    await r.turn("how do deploys work");
    const [first, second] = r.received();
    expect(first!.startsWith("You are navvied.")).toBe(true);
    expect(first).not.toContain("Package rule: tabs only.");
    expect(second!.startsWith("You are navvied.")).toBe(false);
    expect(second).toContain("Package rule: tabs only.");
    expect(second).toContain("Deploys go through the blue slot");
    expect(second!.trim().endsWith("how do deploys work")).toBe(true);
    r.engine.close();
  });

  test("a message cancelled while its context is being read never reaches the program", async () => {
    const p = project();
    let release: () => void = () => undefined;
    const r = claude({ ...p, source: () => new Promise((done) => { release = () => done({ instructions: "slow" }); }) });
    r.engine.handle(prompt("hello"));
    r.engine.handle({ cmd: "cancel" });
    release();
    await r.engine.idle();
    expect(r.engine.busy).toBe(false);
    expect(r.received()).toEqual([]);
    r.engine.close();
  });

  test("a message to a program run once per message, cancelled while its context is being read never starts the program and ends cancelled", async () => {
    const p = project();
    let release: () => void = () => undefined;
    const r = codex({ ...p, source: () => new Promise((done) => { release = () => done({ instructions: "slow" }); }) });
    r.engine.handle(prompt("hello"));
    r.engine.handle({ cmd: "cancel" });
    release();
    await r.engine.idle();
    expect(r.events.filter((e) => e.ev === "done")).toEqual([{ ev: "done", stop: "cancelled" }]);
    expect(existsSync(join(p.cwd, "prompts.log"))).toBe(false);
    r.engine.close();
  });
});
