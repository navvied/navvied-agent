import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";
import { gitEnv } from "../src/git-env.ts";
import { Checkpoints, pinRepository } from "../src/index.ts";
import { cleanupAll, prompt, rig, type Step } from "./helpers.ts";

const dirs: string[] = [];
const tmp = (): string => { const d = realpathSync(mkdtempSync(join(tmpdir(), "navvied-theirs-"))); dirs.push(d); return d; };
afterAll(hook("undo of their changes removes what it made", async () => { await cleanupAll(); await removeTrees(dirs); }), HOOK_MS);
const put = (dir: string, name: string, text: string | Uint8Array): void => { mkdirSync(join(dir, name, ".."), { recursive: true }); writeFileSync(join(dir, name), text); };
const read = (dir: string, name: string): string => readFileSync(join(dir, name), "utf8");
const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, env: gitEnv(), encoding: "utf8" });
const LARGE = new Uint8Array(8_000_001);

const folder = (): string => { const d = tmp(); put(d, "a.txt", "one\n"); put(d, "b.txt", "one\n"); return d; };
const project = (): string => {
  const d = folder();
  git(d, "init", "-q"); git(d, "config", "user.email", "t@t.invalid"); git(d, "config", "user.name", "t"); git(d, "config", "core.autocrlf", "false");
  git(d, "add", "-A"); git(d, "commit", "-qm", "init");
  return d;
};
const store = (home?: string): Checkpoints => new Checkpoints({ dir: join(tmp(), "cp"), session: "s", repositoryOf: pinRepository, ...(home ? { home } : {}) });
const names = (c: Checkpoints, id: string): string[] => c.preview(id)!.map((x) => `${x.change} ${x.path}`).sort();

for (const [kind, made] of [["a git project", project], ["a folder without git", folder]] as const) describe(`undo in ${kind}`, () => {
  test("what the person changed after the agent's work stays, and a file both changed is named", () => {
    const d = made(), c = store();
    const cp = c.begin("agent works", [d]);
    put(d, "a.txt", "agent\n"); put(d, "b.txt", "agent\n"); put(d, "made.txt", "agent\n");
    c.settle(cp.id, true);
    put(d, "b.txt", "agent, then the person\n"); put(d, "own.txt", "the person's\n");
    expect(names(c, cp.id)).toEqual(["remove made.txt", "revert a.txt"]);
    const done = c.restore(cp.id)!;
    expect([done.errors, done.kept]).toEqual([[], [join(d, "b.txt")]]);
    expect([read(d, "a.txt"), read(d, "b.txt"), read(d, "own.txt"), existsSync(join(d, "made.txt"))]).toEqual(["one\n", "agent, then the person\n", "the person's\n", false]);
    expect(c.lastChanged()).toBeUndefined();
    expect(c.lastChanged(true)!.id).toBe(cp.id);
    c.restore(cp.id, true);
    expect([read(d, "b.txt"), read(d, "own.txt")]).toEqual(["one\n", "the person's\n"]);
  });

  test("in a file both changed, only the agent's lines go, over several messages", () => {
    const d = made(), c = store(), lines = (o: Record<number, string> = {}): string => Array.from({ length: 12 }, (_, i) => `${o[i] ?? `line ${i}`}\n`).join("");
    put(d, "a.txt", lines());
    const first = c.begin("first", [d]);
    put(d, "a.txt", lines({ 1: "agent" }));
    c.settle(first.id, true);
    put(d, "a.txt", lines({ 1: "agent", 5: "the person" }));
    const second = c.begin("second", [d]);
    put(d, "a.txt", lines({ 1: "agent", 5: "the person", 9: "agent too" }));
    c.settle(second.id, true);
    put(d, "a.txt", `${lines({ 1: "agent", 5: "the person", 9: "agent too" })}the end, by the person\n`);
    expect(names(c, first.id)).toEqual(["revert a.txt"]);
    const done = c.restore(first.id)!;
    expect([done.errors, done.kept, done.merged]).toEqual([[], [], [join(d, "a.txt")]]);
    expect(read(d, "a.txt")).toBe(`${lines({ 5: "the person" })}the end, by the person\n`);
    expect(c.lastChanged()).toBeUndefined();
  });

  test("a message that changed nothing is never what is undone, whatever the person did since", () => {
    const d = made(), c = store();
    const work = c.begin("agent works", [d]);
    put(d, "a.txt", "agent\n");
    c.settle(work.id, true);
    const talk = c.begin("only a question", [d]);
    c.settle(talk.id, false);
    put(d, "own.txt", "the person's\n");
    expect(c.lastChanged()!.id).toBe(work.id);
    c.restore(work.id);
    expect([read(d, "a.txt"), read(d, "own.txt")]).toEqual(["one\n", "the person's\n"]);
  });

  test("work done on top of the person's change goes back to the person's change", () => {
    const d = made(), c = store();
    const first = c.begin("first", [d]);
    put(d, "a.txt", "agent\n");
    c.settle(first.id, true);
    put(d, "a.txt", "the person's\n");
    const second = c.begin("second", [d]);
    put(d, "a.txt", "agent again\n");
    c.settle(second.id, true);
    expect(c.lastChanged()!.id).toBe(second.id);
    expect(c.restore(second.id)!.kept).toEqual([]);
    expect(read(d, "a.txt")).toBe("the person's\n");
  });

  test("points kept by an earlier version, without the state at the end, still bring everything back", () => {
    const d = made(), c = store(), cp = c.begin("x", [d]);
    put(d, "a.txt", "two\n"); put(d, "new.txt", "new\n");
    expect(names(c, cp.id)).toEqual(["remove new.txt", "revert a.txt"]);
  });

  test("a new file too large to keep a copy of is named and never deleted", () => {
    const d = made(), c = store(), cp = c.begin("x", [d]);
    put(d, "film.bin", LARGE); put(d, "a.txt", "two\n");
    c.settle(cp.id, true);
    const done = c.restore(cp.id)!;
    expect([done.large, existsSync(join(d, "film.bin")), read(d, "a.txt")]).toEqual([[join(d, "film.bin")], true, "one\n"]);
  });
});

describe("undo in a git project", () => {
  test("a large file is not copied into the project's history, and one that was there before is left alone", () => {
    const d = project(), c = store();
    put(d, "film.bin", LARGE);
    const cp = c.begin("x", [d]);
    expect(git(d, "ls-tree", "-r", "--name-only", cp.repos[0]!.commit).split("\n")).not.toContain("film.bin");
    put(d, "film.bin", "small now"); put(d, "a.txt", "two\n");
    expect(names(c, cp.id)).toEqual(["revert a.txt"]);
  });

  test("a tracked file that grows past the limit comes back", () => {
    const d = project(), c = store(), cp = c.begin("x", [d]);
    put(d, "a.txt", LARGE);
    c.settle(cp.id, true);
    c.restore(cp.id);
    expect(read(d, "a.txt")).toBe("one\n");
  });

  test("a home folder that is itself a project is not walked", () => {
    const home = project(), c = store(home), cp = c.begin("x", [home]);
    expect(c.list()).toEqual([]);
    c.add(cp, join(home, "a.txt"));
    put(home, "a.txt", "two\n"); put(home, "diary.txt", "mine\n");
    c.settle(cp.id, true);
    c.restore(cp.id);
    expect([read(home, "a.txt"), read(home, "diary.txt"), git(home, "for-each-ref", "refs/navvied")]).toEqual(["one\n", "mine\n", ""]);
  });
});

test("the agent is told what it left, and puts it back only when asked for all of it", async () => {
  const d = folder();
  const steps: Step[] = [{ calls: [{ name: "Bash", args: { command: "echo red > a.txt; echo red > b.txt" } }] }, { text: "red" }, { calls: [{ name: "Undo", args: {} }] }, { text: "partly" }, { calls: [{ name: "Undo", args: { all: true } }] }, { text: "all" }];
  const r = rig((_req, n) => steps[n]!, { cwd: d, checkpoints: store() });
  const answerTo = async (text: string): Promise<string> => { await r.turn(prompt(text, { mode: "bypass" })); return String(r.provider.requests.at(-1)!.messages.findLast((m) => m.role === "tool")?.content); };
  await answerTo("make it red");
  put(d, "b.txt", "my own words\n");
  const partly = await answerTo("undo that");
  expect(partly).toStartWith("Partly undone");
  expect(partly).toContain(`left as it is, changed again after your work, not by you: ${join(d, "b.txt")}`);
  expect([read(d, "a.txt"), read(d, "b.txt")]).toEqual(["one\n", "my own words\n"]);
  await answerTo("mine too please");
  expect(read(d, "b.txt")).toBe("one\n");
  r.cleanup();
});
