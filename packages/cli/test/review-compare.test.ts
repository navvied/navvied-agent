import { afterAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { SkillBook, compareCost, compareRuns, keep, noteItems, type CompareChange } from "@navvied/engine";
import { pendingChoices } from "@navvied/protocol";
import { Comparisons, compareMemory, compareSkillChange, memoryPending, skillReview, stopComparing, stopMemoryComparing, type Review } from "../src/review.ts";
import { remove, tempDir } from "./helpers.ts";
import { ProjectTrust } from "../src/project-trust.ts";

const NO_PLACE = { home: "/nowhere/home", personal: "/nowhere/navvied" };

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) remove(d); });
const SKILL = "---\nname: notes\ndescription: Keep notes\n---\nWrite them down.\n";

function setup(compare?: CompareChange): { r: Review; root: string; runs: () => number } {
  const root = tempDir(); dirs.push(root);
  let runs = 0;
  const counted: CompareChange | undefined = compare && (async (revision, signal) => { runs++; return compare(revision, signal); });
  const r: Review = {
    cwd: root,
    memory: { project: join(root, "project", ".navvied", "memory.md") },
    book: new SkillBook({ user: join(root, "user"), project: join(root, "project", "skills"), ledger: join(root, "ledger.jsonl") }),
    trust: new ProjectTrust(join(root, "trust.json"), NO_PLACE),
    skills: () => [],
    ...(counted ? { compare: counted } : {}),
  };
  return { r, root, runs: () => runs };
}
const newWins: CompareChange = async () => ({ keep: "new", why: "solves more", before: { solved: 0, total: 1 }, after: { solved: 1, total: 1 } });

describe("a change waiting on a model the person pays for", () => {
  test("a waiting lesson offers the comparison; it runs only when the person chooses it, then the lesson is kept", async () => {
    const { r, runs } = setup(newWins);
    keep(r.memory, { action: "add", scope: "project", text: "The suite needs a clean tree.", kind: "lesson", evidence: "passed: bun test" }, { today: "2026-12-24", origin: "self", stage: true });
    keep(r.memory, { action: "add", scope: "project", text: "A plain note." }, { today: "2026-12-24", origin: "web", stage: true });
    const items = memoryPending(r).items;
    expect(items.map((i) => [i.text, i.compare === true])).toEqual([["The suite needs a clean tree.", true], ["A plain note.", false]]);
    expect(runs()).toBe(0);
    const said = await compareMemory(r, items[0]!.id);
    expect(runs()).toBe(1);
    expect(said[0]).toMatchObject({ ev: "notice" });
    expect(noteItems(r.memory, "project").map((n) => n.body)).toEqual(["The suite needs a clean tree."]);
  });
  test("a waiting skill change offers the comparison; it runs only when the person chooses it, then the change applies", async () => {
    const { r, root, runs } = setup(newWins);
    r.book.edit({ action: "create", name: "notes", scope: "project", text: SKILL }, "agent", true, []);
    const [change] = skillReview(r).items;
    expect(change).toMatchObject({ kind: "change", compare: true });
    expect(runs()).toBe(0);
    await compareSkillChange(r, change!.id);
    expect(runs()).toBe(1);
    expect(existsSync(join(root, "project", "skills", "notes", "SKILL.md"))).toBe(true);
  });
  test("without such a model nothing offers a comparison", () => {
    const { r } = setup();
    keep(r.memory, { action: "add", scope: "project", text: "The suite needs a clean tree.", kind: "lesson", evidence: "passed: bun test" }, { today: "2026-12-24", origin: "self", stage: true });
    r.book.edit({ action: "create", name: "notes", scope: "project", text: SKILL }, "agent", true, []);
    expect(memoryPending(r).items[0]!.compare).toBeUndefined();
    expect(skillReview(r).items[0]!.compare).toBeUndefined();
  });
});

describe("a comparison started from the review", () => {
  const waitsForStop: CompareChange = (_revision, signal) => new Promise((_done, fail) => { signal.addEventListener("abort", () => fail(new Error("the comparison was stopped")), { once: true }); });
  test("runs once per item: a second press only answers the list, the item shows it is being compared with a way to stop it, and stopping ends it", async () => {
    const { r, runs } = setup(waitsForStop);
    const running = new Comparisons();
    const review: Review = { ...r, running, estimates: true };
    keep(review.memory, { action: "add", scope: "project", text: "The suite needs a clean tree.", kind: "lesson", evidence: "passed: bun test" }, { today: "2026-12-24", origin: "self", stage: true });
    const id = memoryPending(review).items[0]!.id;
    const first = compareMemory(review, id);
    const shown = memoryPending(review).items.find((i) => i.id === id)!;
    expect(shown).toMatchObject({ compare: true, comparing: true, cost: compareCost(compareRuns({ kind: "lesson", before: {}, after: {} })) });
    expect(pendingChoices(shown).map((c) => c.action)).toEqual(["stop"]);
    expect((await compareMemory(review, id)).map((e) => e.ev)).toEqual(["memory.pending"]);
    expect(runs()).toBe(1);
    const answered = stopMemoryComparing(review, id);
    expect(answered.map((e) => e.ev), "the answer to stop carries the list, as the terminal waits for it").toEqual(["notice", "memory.pending"]);
    expect((answered[1] as { items: { comparing?: true }[] }).items.some((i) => i.comparing), "and the list no longer says it is being compared").toBe(false);
    expect(((await first)[0] as { msg: string }).msg).toContain("the comparison was stopped");
    const after = memoryPending(review).items;
    expect(after.map((i) => [i.text, i.compare, i.comparing])).toEqual([["The suite needs a clean tree.", true, undefined]]);
    expect(stopComparing(review, id)).toEqual([]);
    expect(stopMemoryComparing(review, id).map((e) => e.ev)).toEqual(["memory.pending"]);
  });
  test("the hub's end stops every comparison it runs", async () => {
    const { r } = setup(waitsForStop);
    const running = new Comparisons();
    const review: Review = { ...r, running };
    r.book.edit({ action: "create", name: "notes", scope: "project", text: SKILL }, "agent", true, []);
    const [change] = skillReview(review).items;
    const going = compareSkillChange(review, change!.id);
    expect(skillReview(review).items[0]).toMatchObject({ comparing: true });
    await running.stopAll();
    expect(((await going)[0] as { msg: string }).msg).toContain("stays proposed");
  });
  test("a custom command's item carries no built-in numbers", () => {
    const { r } = setup(newWins);
    keep(r.memory, { action: "add", scope: "project", text: "The suite needs a clean tree.", kind: "lesson", evidence: "passed: bun test" }, { today: "2026-12-24", origin: "self", stage: true });
    expect(memoryPending(r).items[0]!.cost).toBeUndefined();
  });
});

describe("comparisons of one conversation", () => {
  test("only that conversation's waiting list shows the items it is comparing", async () => {
    const { r } = setup((_revision, signal) => new Promise((_done, fail) => { signal.addEventListener("abort", () => fail(new Error("stopped")), { once: true }); }));
    const running = new Comparisons();
    keep(r.memory, { action: "add", scope: "project", text: "The suite needs a clean tree.", kind: "lesson", evidence: "passed: bun test" }, { today: "2026-12-24", origin: "self", stage: true });
    const mine: Review = { ...r, running, lane: "a" }, other: Review = { ...r, running, lane: "b" };
    const id = memoryPending(mine).items[0]!.id;
    const going = compareMemory(mine, id);
    expect(memoryPending(mine).items.map((i) => i.comparing)).toEqual([true]);
    expect(memoryPending(other).items.some((i) => i.comparing)).toBe(false);
    await running.stopAll();
    await going;
  });
});
