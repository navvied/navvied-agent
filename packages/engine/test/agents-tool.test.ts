import { describe, expect, test } from "bun:test";
import { agentsTool } from "../src/tools/agents.ts";
import type { AgentControl, ToolContext } from "../src/types.ts";
import { Jobs } from "../src/index.ts";

const calls: string[] = [];
const control: AgentControl = {
  list: () => "Rio (leader of web, on)\nMia (web, off)",
  message: (to, text) => { calls.push(`message ${to} ${text}`); return `Sent to ${to}.`; },
  wake: (name) => { calls.push(`wake ${name}`); return `${name} is on.`; },
  stop: (name) => { calls.push(`stop ${name}`); return `${name} is off.`; },
  assign: (name, text) => { calls.push(`assign ${name} ${text}`); return `${name} has the task.`; },
};
const ctx = (agents?: AgentControl): ToolContext => ({ cwd: ".", signal: new AbortController().signal, emit: () => undefined, allowPrivateNetwork: false, jobs: new Jobs(() => undefined), ...(agents ? { colleagues: agents } : {}) });

describe("the Agents tool", () => {
  test("lists, messages, wakes, stops and assigns through the control it is given", async () => {
    expect(await agentsTool.run({ action: "list" }, ctx(control))).toContain("Rio (leader of web, on)");
    expect(await agentsTool.run({ action: "message", to: "web", text: "deploy at 5" }, ctx(control))).toBe("Sent to web.");
    expect(await agentsTool.run({ action: "wake", to: "Mia" }, ctx(control))).toBe("Mia is on.");
    expect(await agentsTool.run({ action: "stop", to: "Mia" }, ctx(control))).toBe("Mia is off.");
    expect(await agentsTool.run({ action: "assign", to: "Mia", text: "review the login page" }, ctx(control))).toBe("Mia has the task.");
    expect(calls).toEqual(["message web deploy at 5", "wake Mia", "stop Mia", "assign Mia review the login page"]);
  });
  test("words small models use are understood, and a missing part comes back with a ready call", async () => {
    expect(await agentsTool.run(agentsTool.fixArgs!({ action: "send", agent: "Mia", message: "hi" }), ctx(control))).toBe("Sent to Mia.");
    expect(await agentsTool.run(agentsTool.fixArgs!({ action: "message", text: "hi" }), ctx(control))).toContain('{"action":"message","to":');
    expect(await agentsTool.run({ action: "dance", to: "Mia" }, ctx(control))).toContain("list, message, wake, stop or assign");
  });
  test("is offered only where agents are kept, and without them says so", async () => {
    expect(agentsTool.offeredWhen!({ small: false, jobs: 0, colleagues: true })).toBe(true);
    expect(agentsTool.offeredWhen!({ small: false, jobs: 0 })).toBe(false);
    expect(await agentsTool.run({ action: "list" }, ctx())).toContain("no other agents here");
  });
});
