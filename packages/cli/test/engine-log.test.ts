import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createEngine } from "../src/create.ts";
import { engineLog } from "../src/engine-log.ts";
import { fakeIO, remove, tempDir } from "./helpers.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach(remove));

const AT = new Date("2026-12-23T19:17:00.000Z");

describe("the engine log", () => {
  test("writes one line per entry with the time, what happened and its fields", () => {
    const lines: string[] = [];
    const log = engineLog({ write: (t) => lines.push(t) }, () => AT);
    log({ conversation: "c1", at: "prompt", qid: "q1" });
    log({ conversation: "c1", at: "model_call", model: "pulse", host: "127.0.0.1:4000" });
    log({ conversation: "c1", at: "first_token", ms: 812 });
    log({ conversation: "c1", at: "turn_end", stop: "end_turn", ms: 2040 });
    expect(lines).toEqual([
      "2026-12-23T19:17:00.000Z prompt conversation=c1 qid=q1\n",
      "2026-12-23T19:17:00.000Z model_call conversation=c1 model=pulse host=127.0.0.1:4000\n",
      "2026-12-23T19:17:00.000Z first_token conversation=c1 ms=812\n",
      "2026-12-23T19:17:00.000Z turn_end conversation=c1 stop=end_turn ms=2040\n",
    ]);
  });
  test("an error with spaces or line breaks stays on one quoted line", () => {
    const lines: string[] = [];
    engineLog({ write: (t) => lines.push(t) }, () => AT)({ conversation: "c1", at: "error", msg: "Sage Mini did not answer.\nTry again" });
    expect(lines).toEqual(['2026-12-23T19:17:00.000Z error conversation=c1 msg="Sage Mini did not answer.\\nTry again"\n']);
  });
  test("an engine made for a conversation writes to the engine log it is given, without the words of the conversation", async () => {
    const state = tempDir(), cwd = tempDir();
    dirs.push(state, cwd);
    mkdirSync(join(state, "navvied"), { recursive: true });
    writeFileSync(join(state, "navvied", "config.json"), JSON.stringify({ models: { pulse: { baseUrl: "http://127.0.0.1:1/v1", model: "pulse-real", window: 8000, display: { name: "Sage Mini" } } } }));
    const f = fakeIO({ env: { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state } });
    const log: string[] = [];
    const created = createEngine({ json: false, yes: false, thinking: false, cwd }, { ...f.io, engineLog: { write: (t) => log.push(t) } }, () => {});
    if (!created.ok) throw new Error(created.error);
    try {
      created.value.engine.handle({ cmd: "prompt", text: "Hello there", qid: "q7" });
      await created.value.engine.idle();
    } finally { created.value.dispose(); }
    const lines = log.join("").split("\n").filter(Boolean).map((l) => l.split(" ")[1]);
    expect(lines).toEqual(["prompt", "model_call", "error", "turn_end"]);
    expect(log.join("")).toContain("qid=q7");
    expect(log.join("")).toContain("model=pulse-real host=127.0.0.1:1");
    expect(log.join("")).toContain("stop=error");
    expect(log.join("")).not.toContain("Hello there");
  });
});
