import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Jobs, SkillBook, defaultTools, loadSkills, noteItems, resolvePending, pendingNotes, stopAllJobs, type Comparison, type Revision } from "../src/index.ts";
import type { ToolContext } from "../src/types.ts";
import { comparePending } from "../src/change-compare.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";
import { cleanupAll, prompt, rig } from "./helpers.ts";
import { COMPARE_MOST_TOKENS, COMPARE_REPEATS, COMPARE_RUN_MOST_MS, COMPARE_TOKENS_PER_RUN, COMPARE_WAITS, EXAMPLES_FILE, compareBudgetMs, compareRuns, compareTokens, heldFromComparing } from "../src/change-compare.ts";

const dirs: string[] = [];
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), "navvied-judge-")); dirs.push(d); return d; };
const jobs = new Jobs(() => {});
afterAll(hook("change judge removes what it made", async () => { await cleanupAll(); await stopAllJobs(); await removeTrees(dirs); jobs.close(); }), HOOK_MS);

const SKILL = "---\nname: release-notes\ndescription: Write release notes\n---\n1. Read the log.\n";
const skillTool = defaultTools().find((t) => t.name === "SkillManage")!;
const rememberTool = defaultTools().find((t) => t.name === "Remember")!;

const verdict = (keep: "new" | "old"): Comparison => ({ keep, why: `the ${keep} one solves more`, before: { solved: 1, total: 2 }, after: { solved: keep === "new" ? 2 : 0, total: 2 } });

function setup(judged: "new" | "old" | "fails", approval: "ask" | "auto" = "auto", untrusted = false) {
  const root = temp();
  const project = join(root, "project");
  mkdirSync(join(project, "release-notes"), { recursive: true });
  writeFileSync(join(project, "release-notes", "SKILL.md"), SKILL);
  const book = new SkillBook({ project, ledger: join(root, "ledger.jsonl") });
  const paths = { project: join(root, ".navvied", "memory.md") };
  const seen: Revision[] = [];
  const ctx = (): ToolContext => ({
    cwd: root, signal: new AbortController().signal, emit: () => {}, allowPrivateNetwork: false, jobs, skillBook: book, memory: paths, said: () => [],
    skills: () => loadSkills({ project: [project], trusted: () => true }), skillApproval: () => approval, ...(untrusted ? { untrusted: true } : {}),
    keep: <T>() => ({ proves: (command: string) => command || undefined, lessonProposed: () => undefined }) as T,
    compare: async (revision) => { seen.push(revision); if (judged === "fails") throw new Error("no model"); return verdict(judged); },
  });
  const skill = () => readFileSync(join(project, "release-notes", "SKILL.md"), "utf8");
  const patch = () => skillTool.run(skillTool.fixArgs!({ action: "patch", name: "release-notes", old: "1. Read the log.", new: "1. Read the log since the last tag." }), ctx());
  const remember = (a: Record<string, unknown>) => rememberTool.run(rememberTool.fixArgs!(a), ctx());
  return { root, book, paths, seen, skill, patch, remember };
}

const lessons = (s: ReturnType<typeof setup>) => noteItems(s.paths, "project").map((n) => n.text);
const comparisons = (s: ReturnType<typeof setup>): { comparison: Comparison }[] => JSON.parse(readFileSync(join(s.root, ".navvied", "memory.eval.json"), "utf8")) as { comparison: Comparison }[];

describe("a changed skill is run against the old one", () => {
  test("the judge sees both versions; a new one judged better is applied, with the numbers beside the record", async () => {
    const s = setup("new");
    expect(await s.patch()).toContain("Applied");
    expect(s.seen[0]).toMatchObject({ kind: "skill", name: "release-notes", before: { "SKILL.md": SKILL } });
    expect(s.seen[0]!.after["SKILL.md"]).toContain("since the last tag");
    expect(s.skill()).toContain("since the last tag");
    expect(s.book.changes()[0]).toMatchObject({ applied: true, outcome: "accepted", comparison: { keep: "new", after: { solved: 2, total: 2 } } });
  });
  test("a worse one is not applied, and why is kept", async () => {
    const s = setup("old");
    expect(await s.patch()).toMatch(/^Not applied: .*the old one solves more/);
    expect(s.skill()).toBe(SKILL);
    expect(s.book.changes()[0]).toMatchObject({ applied: false, outcome: "rejected", comparison: { keep: "old" } });
  });
  test("when the comparison cannot run the change stays proposed", async () => {
    const s = setup("fails");
    expect(await s.patch()).toContain("stays proposed");
    expect(s.skill()).toBe(SKILL);
    expect(s.book.staged()).toHaveLength(1);
  });
  test("a change the person is asked about stays proposed, with its numbers", async () => {
    const s = setup("new", "ask");
    expect(await s.patch()).toContain("waits for the person");
    expect(s.skill()).toBe(SKILL);
    expect(s.book.staged()[0]).toMatchObject({ comparison: { keep: "new" } });
  });
});

describe("text that came from outside is never run to be compared", () => {
  test("a skill change after web text waits for the person, unrun", async () => {
    const s = setup("new", "auto", true);
    expect(await s.patch()).toContain("waits for the person");
    expect(s.seen).toEqual([]);
    expect(s.skill()).toBe(SKILL);
  });
  test("a lesson after web text is kept as before, unrun", async () => {
    const s = setup("new", "auto", true);
    await s.remember({ action: "add", note: "Run tests with bun test", kind: "lesson", evidence: "bun test" });
    expect(s.seen).toEqual([]);
  });
});

describe("a lesson the model saves is proposed, and run against the old one only when the person chooses to compare", () => {
  const first = { action: "add", note: "Run tests with bun test", kind: "lesson", evidence: "bun test" };
  const change = { action: "replace", target: "bun test", note: "Run tests with bun test --timeout 30000", kind: "lesson", evidence: "bun test" };
  const judge = (judged: "new" | "old" | "fails", seen: Revision[]) => async (revision: Revision): Promise<Comparison> => { seen.push(revision); if (judged === "fails") throw new Error("no model"); return verdict(judged); };
  const signal = new AbortController().signal;

  test("a new lesson is proposed with its proof, never run by itself; compared on the person's choice it is judged against none and kept when it is better", async () => {
    const s = setup("new");
    expect(await s.remember(first)).toContain("Proven by: bun test");
    expect(s.seen).toEqual([]);
    expect(lessons(s)).toEqual([]);
    expect(await comparePending(s.paths, pendingNotes(s.paths)[0]!.id, "2026-12-24", judge("new", s.seen), signal)).toContain("Remembered");
    expect(s.seen[0]).toMatchObject({ kind: "lesson", before: {}, project: s.root });
    expect(comparisons(s)[0]!.comparison.keep).toBe("new");
  });
  test("a worse replacement leaves the old lesson", async () => {
    const s = setup("new");
    await s.remember(first);
    await comparePending(s.paths, pendingNotes(s.paths)[0]!.id, "2026-12-24", judge("new", s.seen), signal);
    await s.remember(change);
    const seen: Revision[] = [];
    expect(await comparePending(s.paths, pendingNotes(s.paths)[0]!.id, "2026-12-24", judge("old", seen), signal)).toMatch(/^Not applied:/);
    expect(lessons(s)).toEqual(["Run tests with bun test"]);
    expect(seen[0]!.before["lesson.md"]).toContain("Run tests with bun test");
  });
  test("when the comparison cannot run it stays proposed, and stays a lesson once accepted", async () => {
    const s = setup("fails");
    await s.remember(first);
    expect(await comparePending(s.paths, pendingNotes(s.paths)[0]!.id, "2026-12-24", judge("fails", s.seen), signal)).toContain("stays proposed");
    expect(lessons(s)).toEqual([]);
    expect(resolvePending(s.paths, pendingNotes(s.paths)[0]!.id, true, "2026-12-24")).toContain("Remembered");
    expect(noteItems(s.paths, "project")[0]).toMatchObject({ kind: "lesson", evidence: "passed: bun test" });
  });
});

describe("the reason a change waits reaches the tools", () => {
  test("the engine hands the tools why a change waits, beside the comparison, so a paid model never compares unasked", async () => {
    const seen: unknown[] = [];
    const spy = { ...rememberTool, run: async (_a: unknown, ctx: ToolContext) => { seen.push([ctx.compareHeld, typeof ctx.compare]); return "ok"; } };
    const paths = { project: join(temp(), ".navvied", "memory.md") };
    const held = { asks: true } as const;
    const r = rig((req) => (req.messages.at(-1)?.role === "tool" ? { text: "done" } : { calls: [{ name: "Remember", args: { note: "Run tests with bun test", kind: "lesson", evidence: "bun test" } }] }), { memory: () => paths, compare: async () => verdict("new"), compareHeld: held, tools: [...defaultTools().filter((t) => t.name !== "Remember"), spy as never] });
    await r.turn(prompt("keep the lesson"));
    expect(seen).toEqual([[held, "function"]]);
  });
});

describe("what the person is told before a comparison that may cost money", () => {
  test("the runs it makes and the tokens it is expected to use, capped; a change with nothing to compare on says so", () => {
    const examples = JSON.stringify([{ prompt: "a", expect: { file: "A", equals: "1" } }, { prompt: "b", expect: { file: "B", equals: "2" } }]);
    const skill = { kind: "skill" as const, before: { "SKILL.md": "old", [EXAMPLES_FILE]: examples }, after: { "SKILL.md": "new" } };
    const runs = 2 * COMPARE_REPEATS * 2;
    expect(compareRuns(skill)).toBe(runs);
    expect(heldFromComparing(async () => verdict("new"), { asks: true }, skill)).toBe(`Waiting for the person (may cost money: ${runs} runs, about ${(runs * COMPARE_TOKENS_PER_RUN).toLocaleString("en-US")} tokens, never more than ${COMPARE_MOST_TOKENS.toLocaleString("en-US")}).`);
    expect(compareTokens(10_000)).toBe(COMPARE_MOST_TOKENS);
    expect(heldFromComparing(async () => verdict("new"), { asks: true }, { kind: "skill", before: {}, after: { "SKILL.md": "new" } })).toBe(COMPARE_WAITS.untested);
    expect(heldFromComparing(async () => verdict("new"), undefined, skill)).toBeUndefined();
    expect(heldFromComparing(undefined, undefined, skill)).toBe(COMPARE_WAITS.none);
    expect(heldFromComparing(async () => verdict("new"), { reason: COMPARE_WAITS.program }, skill)).toBe(COMPARE_WAITS.program);
    expect(compareBudgetMs(skill)).toBe(runs * COMPARE_RUN_MOST_MS);
  });
});
