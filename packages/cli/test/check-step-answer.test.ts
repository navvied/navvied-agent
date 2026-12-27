import { describe, expect, test } from "bun:test";
import type { AgentEngine } from "@navvied/engine";
import type { Command, EngineEvent } from "@navvied/protocol";
import { engineRunner } from "../src/a2a-runner.ts";
import { FinalAnswer, lastAnswer } from "../src/unattended.ts";

const turn: EngineEvent[] = [
  { ev: "tool", id: "t1", name: "Bash", status: "running", input: { command: "make" } },
  { ev: "tool", id: "t1", name: "Bash", status: "done", output: "ok" },
  { ev: "text", text: "The build works now." },
  { ev: "tool", id: "check_1", name: "Bash", status: "running", input: { command: "bun run test" }, check: true },
  { ev: "tool", id: "check_1", name: "Bash", status: "done", output: "", check: true },
  { ev: "done", stop: "end_turn" },
];

describe("navvied's own check after the answer never wipes the answer", () => {
  test("a run with nobody there keeps the final answer", () => {
    const answer = new FinalAnswer();
    for (const e of turn) answer.take(e);
    expect(answer.text).toBe("The build works now.");
  });
  test("a conversation that followed a turn reports the last answer", () => {
    expect(lastAnswer(turn)).toBe("The build works now.");
  });
  test("another agent gets the answer", async () => {
    let emit: (e: EngineEvent) => void = () => undefined;
    const engine = { handle: (c: Command) => { if (c.cmd === "prompt") for (const e of turn) emit(e); }, idle: async () => undefined, close() {} } as unknown as AgentEngine;
    const runner = engineRunner((out) => { emit = out; return { ok: true, value: { engine, dispose: () => engine.close() } }; }, "auto");
    const r = await runner.run({ peer: "docs", context: "c1", from: { agent: "Docs helper", name: "docs" }, text: "fix the build", signal: new AbortController().signal, progress() {} });
    expect(r).toEqual({ state: "completed", text: "The build works now." });
  });
});
