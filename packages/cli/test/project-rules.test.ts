import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Options } from "../src/args.ts";
import { guardCommand } from "../src/commands/guard.ts";
import { createEngine } from "../src/create.ts";
import { fakeIO, remove, tempDir } from "./helpers.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach(remove));

function scratch(): string { const d = tempDir(); dirs.push(d); return d; }
function place(cwd: string, content?: string): string {
  const dir = join(cwd, ".navvied");
  mkdirSync(dir, { recursive: true });
  if (content !== undefined) writeFileSync(join(dir, "permissions.json"), content);
  return dir;
}
function home(): { cwd: string; env: Record<string, string> } {
  const state = scratch(), cwd = scratch();
  mkdirSync(join(state, "navvied"), { recursive: true });
  writeFileSync(join(state, "navvied", "config.json"), JSON.stringify({ models: { m: { baseUrl: "http://127.0.0.1:1/v1", model: "x", window: 1000 } } }));
  return { cwd, env: { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state } };
}
function guardIn(cwd: string, call: object): Promise<{ code: number; err: string; out: string }> {
  const h = home();
  const f = fakeIO({ env: h.env, stdin: JSON.stringify({ cwd, ...call }) });
  const options = { json: false, yes: false, thinking: false, cwd: h.cwd } as Options;
  return guardCommand(options, f.io).then((code) => ({ code, err: f.err(), out: f.out() }));
}
describe("project permission rules, read the one way", () => {
  test("a. a damaged project file stops the agent from starting", async () => {
    for (const content of ['{ broken": {', '{"deny":"Bash(rm *)"}', '{"deny":[5]}', '{"denny":[]}', '{"deny":["rm -rf"]}', '{"deny":["Bash(rm *"]}']) {
      const h = home();
      place(h.cwd, content);
      const created = createEngine({ json: false, yes: false, thinking: false, cwd: h.cwd }, fakeIO({ env: h.env }).io, () => {});
      expect(created.ok).toBe(false);
      if (created.ok) throw new Error("expected a refusal");
      expect(created.error).toContain("permissions.json");
    }
  });
  test("b. the guard stops too, saying which file is damaged", async () => {
    const cwd = scratch();
    place(cwd, '{"deny":"Bash(rm *)"}');
    const r = await guardIn(cwd, { tool_name: "Bash", tool_input: { command: "echo hi" } });
    expect(r.code).toBe(2);
    expect(r.err).toContain("permissions.json");
  });
  test("c. the guard stops when the own config is damaged, saying so", async () => {
    const h = home();
    writeFileSync(join(h.env.XDG_CONFIG_HOME!, "navvied", "config.json"), '{ broken":');
    const f = fakeIO({ env: h.env, stdin: JSON.stringify({ cwd: h.cwd, tool_name: "Bash", tool_input: { command: "echo hi" } }) });
    const options = { json: false, yes: false, thinking: false } as Options;
    const code = await guardCommand(options, f.io);
    expect(code).toBe(2);
    expect(f.err()).not.toBe("");
  });
  test("d. no file and a good file both work as today", async () => {
    const h = home();
    const created = createEngine({ json: false, yes: false, thinking: false, cwd: h.cwd }, fakeIO({ env: h.env }).io, () => {});
    expect(created.ok).toBe(true);
    created.ok && created.value.dispose();
    const cwd = scratch();
    const plain = await guardIn(cwd, { tool_name: "Bash", tool_input: { command: "echo hi" } });
    expect(plain.code).toBe(0);
    const withFile = scratch();
    place(withFile, JSON.stringify({ deny: [" Bash(rm *)"] }));
    const denied = await guardIn(withFile, { tool_name: "Bash", tool_input: { command: "rm -rf build" } });
    expect(denied.code).toBe(2);
    const passed = await guardIn(withFile, { tool_name: "Bash", tool_input: { command: "echo hi" } });
    expect(passed.code).toBe(0);
  });
});
