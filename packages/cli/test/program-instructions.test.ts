import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { EngineEvent } from "@navvied/protocol";
import { createEngine } from "../src/create.ts";
import { INSTRUCTION_FILE_NAMES, instructionNamesFor, userInstructionFiles } from "../src/presets.ts";
import { projectTrustFor } from "../src/project-trust.ts";
import { fakeIO, remove, tempDir, until } from "./helpers.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach(remove));
const scratch = (): string => { const d = tempDir(); dirs.push(d); return d; };

const FAKE_PROGRAM = `
const fs = require("fs");
fs.writeFileSync(process.env.STDIN_LOG, fs.readFileSync(0, "utf8"));
const out = (o) => console.log(JSON.stringify(o));
out({ type: "thread.started", thread_id: "T-1" });
out({ type: "item.completed", item: { id: "m", type: "agent_message", text: "ok" } });
out({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } });
`;

test("a program loads its own personal instruction file itself, so navvied leaves that one out and keeps the others", () => {
  const place = { home: "/home/ana", env: {} };
  const [own, codex, third] = userInstructionFiles(place);
  expect(userInstructionFiles(place, { adapter: "stream" })).toEqual([codex!, third!]);
  expect(userInstructionFiles(place, {})).toEqual([codex!, third!]);
  expect(userInstructionFiles(place, { adapter: "codex" })).toEqual([own!, third!]);
});

test("each program loads its own project files itself, so navvied leaves exactly those out and adds the rest", () => {
  expect(instructionNamesFor()).toEqual(INSTRUCTION_FILE_NAMES);
  const claude = instructionNamesFor({ adapter: "stream" }), codex = instructionNamesFor({ adapter: "codex" });
  expect(INSTRUCTION_FILE_NAMES.filter((n) => !claude.includes(n))).toEqual(["CLAUDE.md", "CLAUDE.local.md", ".claude/CLAUDE.md", ".claude/rules/*.md"]);
  expect(INSTRUCTION_FILE_NAMES.filter((n) => !codex.includes(n))).toEqual(["AGENTS.override.md|AGENTS.md"]);
  for (const kept of [claude, codex]) expect(kept).toContain("NAVVIED.md");
});

test("a program brain gets every personal instruction file but the one it loads itself, so nothing is sent twice and nothing is lost", async () => {
  const state = scratch(), cwd = scratch(), script = join(state, "fake-program.js"), log = join(state, "stdin.log");
  writeFileSync(script, FAKE_PROGRAM);
  mkdirSync(join(state, "navvied"), { recursive: true });
  writeFileSync(join(state, "navvied", "config.json"), JSON.stringify({ default: "program", models: { program: { command: process.execPath, args: [script], adapter: "codex", env: { STDIN_LOG: log } } } }));
  const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state };
  const files = userInstructionFiles({ home: state, env });
  for (const [i, file] of files.entries()) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `personal rule ${i}`); }
  mkdirSync(join(cwd, ".git"));
  for (const [name, text] of [["NAVVIED.md", "own project rule"], ["AGENTS.md", "agents project rule"], ["CLAUDE.md", "other project rule"]]) writeFileSync(join(cwd, name!), text!);
  projectTrustFor(env).trustFolder(cwd, true);
  const events: EngineEvent[] = [];
  const created = createEngine({ json: false, yes: false, thinking: false, cwd }, fakeIO({ env }).io, (e) => events.push(e));
  if (!created.ok) throw new Error(created.error);
  created.value.engine.handle({ cmd: "prompt", text: "hello" });
  await until(() => events.some((e) => e.ev === "done"), 20_000);
  const told = readFileSync(log, "utf8");
  expect(told).toContain("personal rule 0");
  expect(told).not.toContain("personal rule 1");
  expect(told).toContain("personal rule 2");
  expect(told).toContain("own project rule");
  expect(told).toContain("other project rule");
  expect(told).not.toContain("agents project rule");
  created.value.dispose();
}, 30_000);
