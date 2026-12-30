import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ANSWER_COMES_BACK, agentsTool } from "../src/tools/agents.ts";
import type { AgentControl, AgentRequest, ToolContext } from "../src/types.ts";
import { Jobs } from "../src/index.ts";

const calls: AgentRequest[] = [];
const control: AgentControl = { act: (r) => { calls.push(r); return r.action === "list" ? "Rio (leader of web, on)\nMia (web, off)" : `${r.action} done`; } };
const ctx = (agents?: AgentControl): ToolContext => ({ cwd: ".", signal: new AbortController().signal, emit: () => undefined, allowPrivateNetwork: false, jobs: new Jobs(() => undefined), mode: "plan", ...(agents ? { colleagues: agents } : {}) });
const run = async (args: Record<string, unknown>): Promise<string> => agentsTool.run(agentsTool.fixArgs!(args), ctx(control));

describe("the Agents tool", () => {
  test("hands every action to the control with the mode the turn runs in", async () => {
    calls.length = 0;
    expect(await run({ action: "list" })).toContain("Rio (leader of web, on)");
    expect(await run({ action: "message", to: "web", text: "deploy at 5" })).toBe("message done");
    expect(await run({ action: "wake", to: "Mia" })).toBe("wake done");
    expect(await run({ action: "assign", to: "Mia", text: "review the login page" })).toBe("assign done");
    expect(await run({ action: "plan", text: "1. read 2. fix" })).toBe("plan done");
    expect(await run({ action: "approve", to: "Mia" })).toBe("approve done");
    expect(calls.map((c) => [c.action, c.to, c.text, c.mode])).toEqual([["list", undefined, undefined, "plan"], ["message", "web", "deploy at 5", "plan"], ["wake", "Mia", undefined, "plan"], ["assign", "Mia", "review the login page", "plan"], ["plan", undefined, "1. read 2. fix", "plan"], ["approve", "Mia", undefined, "plan"]]);
  });
  test("a message or a wake that carries words says the answer comes back by itself, so the model ends its turn instead of waiting or sleeping", async () => {
    const sent: AgentControl = { act: (r) => (r.action === "list" ? "FIKI: off" : `Sent to ${r.to}.`) };
    const said = (args: Record<string, unknown>): Promise<string> => agentsTool.run(agentsTool.fixArgs!(args), ctx(sent));
    expect(await said({ action: "message", to: "FIKI", text: "what is your secret color?" })).toBe(`Sent to FIKI. ${ANSWER_COMES_BACK}`);
    expect(await said({ action: "wake", to: "FIKI", text: "say hi" })).toBe(`Sent to FIKI. ${ANSWER_COMES_BACK}`);
    expect(await said({ action: "list" })).toBe("FIKI: off");
  });
  test("the model is never offered wait: an answer is pushed back as a new message, and a model that still says wait or join is told to end its turn, with nothing asked of the desk", async () => {
    const asked: AgentRequest[] = [];
    const desk: AgentControl = { act: (r) => { asked.push(r); return r.action === "assign" ? `${r.to} has task 4 and is on.` : r.action === "spawn" ? `Ken joined the web team. Ken has the task and is on.` : "There is no agent called ZED."; } };
    const said = (args: Record<string, unknown>): Promise<string> => agentsTool.run(agentsTool.fixArgs!(args), ctx(desk));
    expect((agentsTool.parameters as { properties: { action: { enum: string[] } } }).properties.action.enum).not.toContain("wait");
    expect(agentsTool.description).not.toContain("wait");
    expect(await said({ action: "wait", to: "FIKI" })).toBe(ANSWER_COMES_BACK);
    expect(await said({ action: "join", to: "FIKI" })).toBe(ANSWER_COMES_BACK);
    expect(asked).toEqual([]);
    expect(await said({ action: "assign", to: "Mia", text: "review the login page" })).toBe(`Mia has task 4 and is on. ${ANSWER_COMES_BACK}`);
    expect(await said({ action: "spawn", to: "Ken", text: "check the logs" })).toBe(`Ken joined the web team. Ken has the task and is on. ${ANSWER_COMES_BACK}`);
    expect(await said({ action: "message", to: "ZED", text: "hi" })).toBe("There is no agent called ZED.");
  });
  test("one or several are asked, answered, told, taken back from and watched, in the words models use", async () => {
    calls.length = 0;
    await run({ action: "message", to: ["Mia", "Ken"], text: "status?" });
    await run({ action: "reply", to: "Mia", text: "blue" });
    await run({ action: "FYI", to: "Mia", text: "the key moved" });
    await run({ action: "take_back", to: "Mia" });
    await run({ action: "watch", to: "Mia" });
    expect(calls.map((c) => [c.action, c.to, c.text])).toEqual([["message", "Mia, Ken", "status?"], ["answer", "Mia", "blue"], ["note", "Mia", "the key moved"], ["withdraw", "Mia", undefined], ["watch", "Mia", undefined]]);
    expect(await run({ action: "answer", to: "Mia" })).toStartWith("Error: answer needs more.");
  });
  test("files go along by their full path; a missing one, a folder and one that holds secrets send nothing", async () => {
    calls.length = 0;
    const dir = mkdtempSync(join(tmpdir(), "navvied-files-sent-"));
    writeFileSync(join(dir, "plan.txt"), "x");
    mkdirSync(join(dir, ".ssh"));
    writeFileSync(join(dir, ".ssh", "id_ed25519"), "x");
    symlinkSync(join(dir, ".ssh", "id_ed25519"), join(dir, "innocent.txt"));
    const send = (files: unknown): Promise<string> => agentsTool.run(agentsTool.fixArgs!({ action: "message", to: "Mia", text: "see", files }), { ...ctx(control), cwd: dir }) as Promise<string>;
    expect(await send("plan.txt")).toBe("message done");
    expect(calls[0]!.files).toEqual([join(dir, "plan.txt")]);
    expect(await send(["plan.txt", "gone.txt"])).toContain("gone.txt is not a file, so nothing was sent");
    expect(await send(["."])).toContain("is not a file");
    for (const secret of [".ssh/id_ed25519", "innocent.txt"]) expect(await send([secret])).toContain("holds secrets and is not sent");
    expect(calls).toHaveLength(1);
    rmSync(dir, { recursive: true, force: true });
  });
  test("team tasks: add with an owner and what it waits on, take, update the status, list", async () => {
    calls.length = 0;
    expect(await run({ action: "add", text: "Build the page", to: "Mia", after: ["1", 2] })).toBe("add done");
    expect(await run({ action: "take", task: "3" })).toBe("take done");
    expect(await run({ action: "update", task: 3, status: "Completed" })).toBe("update done");
    expect(await run({ action: "tasks" })).toBe("tasks done");
    expect(calls.map(({ mode: _m, ...c }) => c)).toEqual([{ action: "add", to: "Mia", text: "Build the page", after: [1, 2] }, { action: "take", task: 3 }, { action: "update", task: 3, status: "completed" }, { action: "tasks" }]);
  });
  test("spawn hands on the helper's own model and effort; an effort that is not a level is refused", async () => {
    calls.length = 0;
    expect(await run({ action: "spawn", to: "Ken", text: "check the logs", model: "quick", effort: "High" })).toBe("spawn done");
    expect(await run({ action: "spawn", to: "Ken", text: "check the logs", effort: "loud" })).toBe("Error: effort is minimal, low, medium, high, xhigh or max.");
    expect(calls.map(({ mode: _m, ...c }) => c)).toEqual([{ action: "spawn", to: "Ken", text: "check the logs", model: "quick", effort: "high" }]);
  });
  test("words small models use are understood, and a missing part comes back with a ready call", async () => {
    calls.length = 0;
    expect(await run({ action: "send", agent: "Mia", message: "hi" })).toBe("message done");
    expect(await run({ action: "message", text: "hi" })).toContain('{"action":"message","to":');
    expect(await run({ action: "take" })).toContain('{"action":"take","task":1}');
    expect(await run({ action: "update", task: 1, status: "finished" })).toContain("status is pending, in_progress, completed or deleted");
    expect(await run({ action: "dance", to: "Mia" })).toContain("Error: action is list, message, wake, stop, assign");
    expect(calls.map((c) => c.action)).toEqual(["message"]);
  });
  test("is offered only where agents are kept, and without them says so", async () => {
    expect(agentsTool.offeredWhen!({ small: false, jobs: 0, colleagues: true })).toBe(true);
    expect(agentsTool.offeredWhen!({ small: false, jobs: 0 })).toBe(false);
    expect(await agentsTool.run({ action: "list" }, ctx())).toContain("no other agents here");
  });
});
