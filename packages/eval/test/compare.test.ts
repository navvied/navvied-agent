import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COST_MARGIN, compareRevision, installRevision } from "../src/revision.ts";
import { COMPARE_REPEATS } from "../../engine/src/change-compare.ts";
import { main } from "../src/main.ts";
import type { TaskResult } from "../src/run.ts";
import type { Task } from "../src/task.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), "navvied-compare-test-")); dirs.push(d); return d; };
afterAll(hook("compare removes what it made", async () => removeTrees(dirs)), HOOK_MS);

const tasks = [{ id: "one" }, { id: "two" }] as Task[];
const result = (task: string, passed: boolean, extra: Partial<TaskResult> = {}): TaskResult => ({ task, model: "m", passed, reason: passed ? "solved" : "check failed", ms: 1, modelCalls: 1, toolCalls: 2, inTokens: 20, outTokens: 10, peakContext: 0, exitCode: 0, ...extra });
const revision = { kind: "skill" as const, name: "notes", before: { "SKILL.md": "old" }, after: { "SKILL.md": "new" } };
const scoring = (old: string[], fresh: string[]) => async (task: Task, files: Record<string, string>) => result(task.id, (files["SKILL.md"] === "new" ? fresh : old).includes(task.id));

describe("comparing two versions on the same tasks", () => {
  test("the one that solves more is kept, with the numbers, the repeats, the tasks and why", async () => {
    expect(await compareRevision(revision, tasks, 1, scoring(["one"], ["one", "two"]))).toEqual({ keep: "new", why: "the new version solves 2 of 2 runs (2.0 steps, 30 tokens a run), the old one 1 of 2 runs (2.0 steps, 30 tokens a run)", before: { solved: 1, total: 2, steps: 2, tokens: 30 }, after: { solved: 2, total: 2, steps: 2, tokens: 30 }, repeats: 1, tasks: ["one", "two"] });
    expect((await compareRevision(revision, tasks, 1, scoring(["one", "two"], ["one"]))).keep).toBe("old");
  });
  test(`solving as many is not better: the new one is kept only when it takes fewer steps, or as many steps and fewer tokens, by more than ${COST_MARGIN * 100}%`, async () => {
    const costing = (old: Partial<TaskResult>, fresh: Partial<TaskResult>) => async (task: Task, files: Record<string, string>) => result(task.id, true, files["SKILL.md"] === "new" ? fresh : old);
    expect((await compareRevision(revision, tasks, 2, costing({ toolCalls: 4 }, { toolCalls: 3 }))).keep).toBe("new");
    expect((await compareRevision(revision, tasks, 2, costing({ toolCalls: 3 }, { toolCalls: 4 }))).keep).toBe("old");
    expect((await compareRevision(revision, tasks, 2, costing({ toolCalls: 3, inTokens: 900 }, { toolCalls: 3, inTokens: 800 }))).keep).toBe("new");
    expect((await compareRevision(revision, tasks, 2, costing({ toolCalls: 3, inTokens: 800 }, { toolCalls: 3, inTokens: 900 }))).keep).toBe("old");
    expect((await compareRevision(revision, tasks, 2, costing({ toolCalls: 20 }, { toolCalls: 19 }))).keep, "a step fewer in twenty is within the margin, and the tokens are no fewer").toBe("old");
    expect((await compareRevision(revision, tasks, 2, costing({ inTokens: 1000 }, { inTokens: 960 }))).keep, "four percent fewer tokens is within the margin").toBe("old");
    expect(await compareRevision(revision, tasks, 2, costing({}, {}))).toMatchObject({ keep: "old", before: { solved: 4, total: 4 }, after: { solved: 4, total: 4 }, repeats: 2 });
  });
  test("runs that measured nothing are an error, never a verdict", async () => {
    await expect(compareRevision(revision, tasks, 1, async (t) => result(t.id, false))).rejects.toThrow("no task with either");
    await expect(compareRevision(revision, tasks, 1, async (t) => result(t.id, false, { reason: "skipped" }))).rejects.toThrow("no run");
    await expect(compareRevision(revision, tasks, 1, async (t) => result(t.id, false, { modelErrors: 1 }))).rejects.toThrow("model failed");
    await expect(compareRevision(revision, [], 1, async (t) => result(t.id, true))).rejects.toThrow("no task exercises");
  });
  test("a skill is laid in the project's skills, a lesson is added to the notes, an empty side leaves nothing", () => {
    const dir = temp();
    mkdirSync(join(dir, ".navvied"), { recursive: true });
    writeFileSync(join(dir, ".navvied", "memory.md"), "## Old\n- id: aaaaaa\n\nOld\n");
    installRevision(dir, "skill", "notes", { "SKILL.md": "s", "a/b.txt": "b" });
    expect(readFileSync(join(dir, ".navvied", "skills", "notes", "a", "b.txt"), "utf8")).toBe("b");
    installRevision(dir, "skill", "notes", {});
    expect(existsSync(join(dir, ".navvied", "skills", "notes"))).toBe(false);
    installRevision(dir, "lesson", "x", { "lesson.md": "## New\n- id: bbbbbb\n\nNew\n" });
    expect(readFileSync(join(dir, ".navvied", "memory.md"), "utf8")).toBe("## Old\n- id: aaaaaa\n\nOld\n\n## New\n- id: bbbbbb\n\nNew\n");
  });
});

describe("the compare command, through the real program with the scripted model", () => {
  test("each version is run in place and the verdict is written beside the new one", async () => {
    const root = temp(), task = join(root, "tasks", "needs-new");
    mkdirSync(join(task, "repo"), { recursive: true });
    mkdirSync(join(task, "solution"), { recursive: true });
    writeFileSync(join(task, "repo", "README.md"), "x\n");
    writeFileSync(join(task, "solution", "OUT.txt"), "x\n");
    writeFileSync(join(task, "task.json"), JSON.stringify({ id: "needs-new", title: "t", kind: "agent", level: 1, lang: "none", prompt: "Do it.", check: "grep -q marker .navvied/skills/notes/SKILL.md", protect: ["README.md"] }));
    const skill = (dir: string, word: string): string => { mkdirSync(join(root, dir), { recursive: true }); writeFileSync(join(root, dir, "SKILL.md"), `---\nname: notes\ndescription: d\n---\n${word}\n`); return join(root, dir); };
    const out = join(root, "verdict.json");
    expect(await main(["compare", "--kind", "skill", "--name", "notes", "--old", skill("old", "plain"), "--new", skill("new", "marker"), "--tasks-dir", join(root, "tasks"), "--tasks", "needs-new", "--mock", "lazy", "--out", out])).toBe(0);
    expect(JSON.parse(readFileSync(out, "utf8"))).toMatchObject({ keep: "new", before: { solved: 0, total: COMPARE_REPEATS }, after: { solved: COMPARE_REPEATS, total: COMPARE_REPEATS }, repeats: COMPARE_REPEATS, tasks: ["needs-new"] });
  }, 180_000);
  test("a real model is never asked without a limit and a yes", async () => {
    expect(await main(["compare", "--kind", "skill", "--name", "n", "--new", temp(), "--tasks", "fix-off-by-one", "--upstream", "http://127.0.0.1:1/v1", "--upstream-model", "m"])).toBe(2);
  });
});
