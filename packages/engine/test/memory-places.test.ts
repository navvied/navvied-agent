import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EngineEvent } from "@navvied/protocol";
import { MEMORY_FILE, SMALL_NOTES_PER_TURN, defaultTools, inReach, keep, lastChange, memoryText, noteItems, pendingEvent, pendingNotes, readNotes, resolvePending, retiredItems, undoChange, unretire, keepRecord, Jobs, HISTORY_MOST } from "../src/index.ts";
import type { MemoryOp, MemoryPaths, MemoryWho } from "../src/index.ts";
import type { ToolContext } from "../src/types.ts";
import { cleanupAll, prompt, rig, toldTo } from "./helpers.ts";
import { stopAllJobs } from "../src/index.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), "navvied-places-")); dirs.push(d); return d; };
afterAll(hook("memory places removes what it made", async () => { await stopAllJobs(); await removeTrees(dirs); await cleanupAll(); }), HOOK_MS);

const TODAY = "2026-12-24";
const person: MemoryWho = { today: TODAY, origin: "user" };
const agent: MemoryWho = { today: TODAY, origin: "self" };
const project = (): { root: string; dir: string; paths: MemoryPaths } => {
  const root = temp(), dir = join(root, "project");
  mkdirSync(dir, { recursive: true });
  return { root, dir, paths: { user: join(root, "config", MEMORY_FILE), project: join(dir, ".navvied", MEMORY_FILE) } };
};
const add = (p: MemoryPaths, op: Omit<Extract<MemoryOp, { action: "add" }>, "action">, who: MemoryWho = person): string => keep(p, { action: "add", ...op }, who);

const tool = defaultTools().find((t) => t.name === "Remember")!;
const ctx = (memory: MemoryPaths, more: Partial<ToolContext> = {}): ToolContext => ({ cwd: ".", signal: new AbortController().signal, emit: () => undefined, allowPrivateNetwork: false, jobs: new Jobs(() => undefined), memory, ...more });

describe("a conversation's own place", () => {
  test("a note kept in one conversation is used from its next turn and never seen by another conversation", async () => {
    const { root, paths } = project();
    const at = (id: string): MemoryPaths => ({ ...paths, conversation: join(root, "config", "agents", id, MEMORY_FILE) });
    const instructions = (r?: { userText: string; touched: readonly string[]; small: boolean; conversation: string }): string | undefined => (r ? memoryText(at(r.conversation), r.userText, undefined, r.small, r.touched) : undefined);
    const mine = rig((_req, n) => (n === 0 ? { calls: [{ name: "Remember", args: { note: "Your name here is JOKO", scope: "conversation" } }] } : { text: "ok" }), { memory: at, instructions });
    await mine.turn(prompt("Remember, your name here is JOKO"));
    await mine.turn(prompt("what is your name?"));
    expect(toldTo(mine.provider.requests.at(-1)!)).toContain("Your name here is JOKO");
    expect(toldTo(mine.provider.requests[0]!)).not.toContain("Notes you kept in this conversation");
    expect(mine.of("memory.remembered")).toEqual([{ ev: "memory.remembered", id: expect.any(String), scope: "conversation", title: "Your name here is JOKO", at: expect.any(Number) }]);
    expect(noteItems(at(mine.engine.sessionId), "conversation").map((n) => n.body)).toEqual(["Your name here is JOKO"]);
    const other = rig(() => ({ text: "ok" }), { memory: at, instructions });
    await other.turn(prompt("what is your name?"));
    expect(other.engine.sessionId).not.toBe(mine.engine.sessionId);
    expect(toldTo(other.provider.requests[0]!)).not.toContain("JOKO");
    expect(noteItems(at(other.engine.sessionId), "conversation")).toEqual([]);
    mine.cleanup(); other.cleanup();
  });
});

describe("folder and path places", () => {
  test("a folder's notes are read only once the conversation works in that folder, the nearest folder first", () => {
    const { dir, paths } = project();
    const file = join(dir, "web", "src", "app.ts");
    expect(inReach(paths, [file]).folders).toEqual([join(dir, "web", "src", ".navvied", MEMORY_FILE), join(dir, "web", ".navvied", MEMORY_FILE)]);
    expect(add({ ...paths, folders: [join(dir, "web", ".navvied", MEMORY_FILE)] }, { scope: "folder", text: "The web folder builds with make web" })).toContain("Remembered for this folder");
    expect(memoryText(paths, "how do I build", undefined, false, [])).toBeUndefined();
    expect(memoryText(paths, "how do I build", undefined, false, [file])).toContain("The web folder builds with make web");
    expect(memoryText(paths, "how do I build", undefined, false, [join(dir, "api", "main.ts")])).toBeUndefined();
  });
  test("a path note lives in the project's file with its globs and is given only when a touched file matches", () => {
    const { dir, paths } = project();
    expect(add(paths, { scope: "path", text: "Components use the shared helpers" })).toContain("needs paths");
    expect(add(paths, { scope: "path", text: "Components use the shared helpers", paths: ["src/ui/**/*.ts"] })).toContain("Remembered for matching files");
    expect(readFileSync(paths.project!, "utf8")).toContain("- paths: src/ui/**/*.ts");
    expect(noteItems(paths, "path").map((n) => [n.body, n.paths])).toEqual([["Components use the shared helpers", ["src/ui/**/*.ts"]]]);
    expect(noteItems(paths, "project")).toEqual([]);
    expect(memoryText(paths, "fix it", undefined, false, [join(dir, "src", "db.ts")])).toBeUndefined();
    expect(memoryText(paths, "fix it", undefined, false, [join(dir, "src", "ui", "button.ts")])).toContain("Components use the shared helpers");
  });
});

describe("the team place", () => {
  test("a member's note waits for approval; the person's own is kept at once", () => {
    const { root, paths } = project();
    const p = { ...paths, team: join(root, "config", "teams", "core", MEMORY_FILE) };
    expect(add(p, { scope: "team", text: "Releases go out on Fridays" }, agent)).toContain("the person is asked first");
    expect(readNotes(p.team)).toBe("");
    const [waiting] = pendingNotes(p);
    expect(waiting).toMatchObject({ scope: "team", origin: "self" });
    expect(resolvePending(p, waiting!.id, true, TODAY)).toContain("Remembered for the team");
    expect(add(p, { scope: "team", text: "Reviews need two people" })).toContain("Remembered for the team");
    expect(noteItems(p, "team").map((n) => [n.body, n.origin])).toEqual([["Releases go out on Fridays", "self"], ["Reviews need two people", "user"]]);
  });
  test("a waiting team note carries its team's name in the list the person sees", () => {
    const { root, paths } = project();
    const p = { ...paths, team: join(root, "config", "teams", "core", MEMORY_FILE), teamName: "core" };
    add(p, { scope: "team", text: "Releases go out on Fridays" }, agent);
    add(p, { scope: "project", text: "The build needs bun" }, { ...agent, stage: true });
    expect(pendingEvent(p).items.map((n) => [n.scope, n.team])).toEqual([["team", "core"], ["project", undefined]]);
  });
  test("an answer kept to the team place takes only a team note: a note waiting for another place stays for the person", () => {
    const { root, paths } = project();
    const p = { ...paths, team: join(root, "config", "teams", "core", MEMORY_FILE) };
    add(p, { scope: "project", text: "The build needs bun" }, { ...agent, stage: true });
    add(p, { scope: "team", text: "Releases go out on Fridays" }, agent);
    const mine = pendingNotes(p).find((n) => n.scope === "project"), team = pendingNotes(p).find((n) => n.scope === "team");
    expect(resolvePending(p, mine!.id, true, TODAY, "team")).toBe(`Error: nothing waiting with id ${mine!.id}.`);
    expect(pendingNotes(p).map((n) => n.scope).sort()).toEqual(["project", "team"]);
    expect(resolvePending(p, team!.id, false, TODAY, "team")).toBe("Dropped.");
    expect(pendingNotes(p).map((n) => n.scope)).toEqual(["project"]);
  });
});

describe("one budget for every place", () => {
  test("the nearest place is chosen first when the budget is full, a small model gets fewer, and no record is cut", () => {
    const { dir, paths } = project();
    const file = join(dir, "deploy", "ship.sh");
    for (const word of ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"]) add(paths, { scope: "user", text: `Deploy notes ${word} for the deploy script` });
    add({ ...paths, folders: [join(dir, "deploy", ".navvied", MEMORY_FILE)] }, { scope: "folder", text: "Deploy from here with the deploy script and a yes" });
    const small = memoryText(paths, "deploy script", undefined, true, [file])!;
    const rows = small.split("\n").filter((l) => l.startsWith("- "));
    expect(small).toContain("Deploy from here with the deploy script and a yes");
    expect(rows.length).toBe(SMALL_NOTES_PER_TURN);
    expect(rows.every((r) => /: Deploy (notes [a-z]+ for the deploy script|from here with the deploy script and a yes)$/.test(r))).toBe(true);
    expect(memoryText(paths, "deploy script", undefined, false, [file])!.split("\n").filter((l) => l.startsWith("- ")).length).toBeGreaterThan(SMALL_NOTES_PER_TURN);
  });
});

describe("retire and undo", () => {
  const said = (r: ReturnType<typeof undoChange>): string => r.said;
  test("retire keeps the record in its file as history; undo takes back the last change, one at a time", () => {
    const { paths } = project();
    add(paths, { scope: "project", text: "Use tabs" });
    const [tabs] = noteItems(paths, "project");
    expect(keep(paths, { action: "retire", scope: "project", target: tabs!.id }, person)).toBe("Retired for this project: Use tabs");
    expect(readFileSync(paths.project!, "utf8")).toContain("- status: retired");
    expect(noteItems(paths)).toEqual([]);
    expect(memoryText(paths, "tabs")).toBeUndefined();
    expect(lastChange(paths)).toEqual({ id: tabs!.id, title: "Use tabs", at: expect.any(Number) });
    expect(said(undoChange(paths))).toBe("Undone: Use tabs");
    expect(noteItems(paths).map((n) => [n.body, n.status])).toEqual([["Use tabs", "active"]]);
    expect(said(undoChange(paths))).toBe("Undone: Use tabs");
    expect(noteItems(paths)).toEqual([]);
    expect(said(undoChange(paths))).toBe("Error: there is nothing to undo.");
  });
  test("a retired note is listed apart with its place and file, comes back by its id, place and file long after other changes, and the bringing back can be undone", () => {
    const { paths } = project();
    add(paths, { scope: "project", text: "Use tabs" });
    add(paths, { scope: "user", text: "Answer in short sentences" });
    const [tabs] = noteItems(paths, "project");
    keep(paths, { action: "retire", scope: "project", target: tabs!.id }, person);
    add(paths, { scope: "project", text: "Builds run with make" });
    add(paths, { scope: "user", text: "Works at night" });
    expect(retiredItems(paths)).toEqual([{ id: tabs!.id, scope: "project", file: paths.project!, title: "Use tabs", body: "Use tabs" }]);
    expect(retiredItems(paths, "user")).toEqual([]);
    expect(unretire(paths, "user", tabs!.id, paths.user!, person)).toBe("Error: that note is not retired.");
    expect(unretire(paths, "project", tabs!.id, paths.user!, person)).toBe("Error: that note is not retired.");
    expect(unretire(paths, "project", tabs!.id, paths.project!, person)).toBe("Brought back for this project: Use tabs");
    expect(retiredItems(paths)).toEqual([]);
    expect(noteItems(paths, "project").map((n) => [n.body, n.status])).toEqual([["Use tabs", "active"], ["Builds run with make", "active"]]);
    expect(readFileSync(paths.project!, "utf8")).not.toMatch(/- (before|retired):/);
    expect(memoryText(paths, "tabs")).toContain("Use tabs");
    expect(unretire(paths, "project", tabs!.id, paths.project!, person)).toBe("Error: that note is not retired.");
    expect(lastChange(paths)).toEqual({ id: tabs!.id, title: "Use tabs", at: expect.any(Number) });
    expect(said(undoChange(paths))).toBe("Undone: Use tabs");
    expect(retiredItems(paths).map((r) => r.id)).toEqual([tabs!.id]);
  });
  test("a retire that waits for the person stays a retire: accepting it retires the note, and Bring back works", () => {
    const { paths } = project();
    add(paths, { scope: "project", text: "Use tabs" });
    const [tabs] = noteItems(paths, "project");
    keep(paths, { action: "retire", scope: "project", target: tabs!.id }, { ...agent, stage: true });
    const [waiting] = pendingNotes(paths);
    expect(waiting).toMatchObject({ action: "retire", target: tabs!.id });
    expect(pendingEvent(paths).items[0]).toMatchObject({ action: "retire" });
    resolvePending(paths, waiting!.id, true, TODAY);
    expect(readFileSync(paths.project!, "utf8")).toContain("- status: retired");
    expect(retiredItems(paths).map((r) => r.id)).toEqual([tabs!.id]);
    expect(unretire(paths, "project", tabs!.id, paths.project!, person)).toBe("Brought back for this project: Use tabs");
  });
  test("a retired note says the day it was retired by the clock it was given", () => {
    const { paths } = project();
    add(paths, { scope: "project", text: "Use tabs" });
    const [tabs] = noteItems(paths, "project");
    keep(paths, { action: "retire", scope: "project", target: tabs!.id }, { today: "2026-11-30", origin: "user" });
    expect(readFileSync(paths.project!, "utf8")).toContain("- retired: 2026-11-30");
  });
  test("a retired note whose twin was kept since in another place is not brought back twice either", () => {
    const { paths } = project();
    add(paths, { scope: "project", text: "Answer in short sentences" });
    const [first] = noteItems(paths, "project");
    keep(paths, { action: "retire", scope: "project", target: first!.id }, person);
    add(paths, { scope: "user", text: "Answer in short sentences" });
    expect(noteItems(paths, "user")).toHaveLength(1);
    expect(unretire(paths, "project", first!.id, paths.project!, person)).toMatch(/^That is already remembered \(/);
    expect(noteItems(paths, "project")).toEqual([]);
  });
  test("a retired note keeps the status it had: an out-of-date note comes back out of date", () => {
    const { paths } = project();
    add(paths, { scope: "project", text: "Deploys use deploy.sh", status: "stale" });
    const [deploys] = noteItems(paths, "project");
    keep(paths, { action: "retire", scope: "project", target: deploys!.id }, person);
    expect(readFileSync(paths.project!, "utf8")).toContain("- before: stale");
    unretire(paths, "project", deploys!.id, paths.project!, person);
    expect(noteItems(paths, "project").map((n) => n.status)).toEqual(["stale"]);
  });
  test("a retired note whose twin was kept again since is not brought back twice", () => {
    const { paths } = project();
    add(paths, { scope: "project", text: "Use tabs for indentation" });
    const [first] = noteItems(paths, "project");
    keep(paths, { action: "retire", scope: "project", target: first!.id }, person);
    add(paths, { scope: "project", text: "Use tabs for indentation" });
    expect(unretire(paths, "project", first!.id, paths.project!, person)).toMatch(/^That is already remembered \(/);
    expect(noteItems(paths, "project")).toHaveLength(1);
    expect(retiredItems(paths).map((r) => r.id)).toEqual([first!.id]);
  });
  test("the retired list is bounded and newest first", () => {
    const { paths } = project();
    for (let i = 0; i < HISTORY_MOST + 5; i++) add(paths, { scope: "project", text: `Fact number ${i} about the build` });
    for (const n of noteItems(paths, "project")) keep(paths, { action: "retire", scope: "project", target: n.id }, person);
    const listed = retiredItems(paths);
    expect(listed).toHaveLength(HISTORY_MOST);
    expect(listed[0]!.title).toBe(`Fact number ${HISTORY_MOST + 4} about the build`);
  });
  test("the same id in two folders of one place is listed twice and comes back only from the file named", () => {
    const { dir, paths } = project();
    const a = join(dir, "a", ".navvied", MEMORY_FILE), b = join(dir, "b", ".navvied", MEMORY_FILE);
    const record = (title: string): string => `# Notes\n\n## ${title}\n- kind: note\n- status: retired\n- id: same01\n\n${title}.\n\n`;
    for (const [file, title] of [[a, "Uses pnpm"], [b, "Uses yarn"]] as const) { mkdirSync(join(file, ".."), { recursive: true }); writeFileSync(file, record(title)); }
    const both: MemoryPaths = { ...paths, folders: [a, b] };
    expect(retiredItems(both, "folder").map((r) => [r.id, r.file])).toEqual(expect.arrayContaining([["same01", a], ["same01", b]]));
    expect(unretire(both, "folder", "same01", b, person)).toBe("Brought back for this folder: Uses yarn.");
    expect(noteItems(both, "folder").map((n) => n.title)).toEqual(["Uses yarn"]);
    expect(retiredItems(both, "folder").map((r) => r.file)).toEqual([a]);
  });
  test("undo of one note works by its record, whatever changed after it in its place, and keeps a hand edit of the rest", () => {
    const { paths } = project();
    add(paths, { scope: "project", text: "Tests run with bun" });
    add(paths, { scope: "project", text: "Builds run with make" });
    add(paths, { scope: "user", text: "Answer in short sentences" });
    const [tests, builds] = noteItems(paths, "project");
    expect(undoChange(paths, builds!.id)).toEqual({ said: "Undone: Builds run with make", undone: { id: builds!.id, at: expect.any(Number), title: "Builds run with make" } });
    expect(said(undoChange(paths))).toBe("Undone: Answer in short sentences");
    writeFileSync(paths.project!, `free text the person wrote\n${readNotes(paths.project!)}`);
    expect(said(undoChange(paths, tests!.id))).toBe("Undone: Tests run with bun");
    expect(noteItems(paths, "project")).toEqual([]);
    expect(readNotes(paths.project!)).toContain("free text the person wrote");
  });
  test("what was remembered is undone by the time of that change, never a later change to the same note", () => {
    const { paths } = project();
    const kept = keepRecord(paths, { action: "add", scope: "project", text: "Deploy on Fridays" }, agent).saved!;
    expect(kept).toEqual({ id: expect.any(String), scope: "project", title: "Deploy on Fridays", at: expect.any(Number) });
    keep(paths, { action: "replace", scope: "project", target: kept.id, text: "Deploy on Thursdays" }, person);
    expect(said(undoChange(paths, kept.id, kept.at))).toContain("Changed again since. Edit it in Memory.");
    expect(noteItems(paths, "project").map((n) => n.body)).toEqual(["Deploy on Thursdays"]);
    const last = lastChange(paths)!;
    expect(undoChange(paths, last.id, last.at).undone).toEqual({ id: kept.id, at: last.at, title: "Deploy on Thursdays" });
    expect(undoChange(paths, kept.id, kept.at)).toEqual({ said: "Undone: Deploy on Fridays", undone: { id: kept.id, at: kept.at as number, title: "Deploy on Fridays" } });
    expect(noteItems(paths, "project")).toEqual([]);
  });
  test("a note carries what it said before each change, newest first, and says when it can be undone", () => {
    const { paths } = project();
    add(paths, { scope: "project", text: "Use tabs" });
    const [tabs] = noteItems(paths, "project");
    expect(tabs!.history).toBeUndefined();
    expect(tabs!.undoable).toBe(true);
    keep(paths, { action: "replace", scope: "project", target: tabs!.id, text: "Use two spaces", tags: ["style"] }, person);
    keep(paths, { action: "replace", scope: "project", target: tabs!.id, text: "Use four spaces" }, person);
    add(paths, { scope: "project", text: "Tests run with bun" });
    const [spaces, tests] = noteItems(paths, "project");
    expect(spaces!.history).toEqual([{ at: expect.any(Number), title: "Use two spaces", body: "Use two spaces", tags: ["style"] }, { at: expect.any(Number), title: "Use tabs", body: "Use tabs", tags: [] }]);
    expect(spaces!.history![0]!.at).toBeGreaterThanOrEqual(spaces!.history![1]!.at);
    expect(spaces!.undoable).toBeUndefined();
    expect(tests!.undoable).toBe(true);
    writeFileSync(paths.project!, `${readNotes(paths.project!)}free text the person wrote\n`);
    expect(noteItems(paths, "project").some((n) => n.undoable)).toBe(false);
  });
});

describe("Remember reads a place named in the wrong field", () => {
  test("a small model that names the place as target or where still keeps the note in that place", async () => {
    const { paths } = project();
    const said = (): string[] => ["Remember, I use a Mac and an Android phone."];
    for (const field of ["target", "where", "place"]) {
      const fixed = tool.fixArgs!({ action: "add", [field]: "user", note: `I use a Mac and an Android phone ${field}` });
      expect(fixed.scope).toBe("user");
      expect(fixed.target).toBeUndefined();
    }
    await tool.run(tool.fixArgs!({ action: "add", target: "user", note: "I use a Mac and an Android phone" }), ctx(paths, { said }));
    expect(noteItems(paths, "user").map((n) => n.body)).toEqual(["I use a Mac and an Android phone"]);
    expect(noteItems(paths, "project")).toEqual([]);
  });
});

describe("Remember keeps the person's words", () => {
  test("a note with a name the person never wrote waits for approval with that word shown; one in their words is theirs at once", async () => {
    const { paths } = project();
    const said = (): string[] => ["Remember, I use a Mac and an Android phone."];
    const events: EngineEvent[] = [];
    const run = (args: Record<string, unknown>): Promise<string> => tool.run(args, ctx(paths, { said, emit: (e) => { events.push(e); } }));
    const held = await run({ note: "User uses a Mac and an Android phone, also BlueStacks", scope: "user" });
    expect(held).toContain("the person is asked first");
    expect(held).toContain("BlueStacks");
    expect(readNotes(paths.user)).toBe("");
    expect(pendingNotes(paths)).toMatchObject([{ scope: "user", origin: "self", source: "tool", unsupported: expect.arrayContaining(["BlueStacks"]) }]);
    expect(events).toEqual([]);
    expect(await run({ note: "User uses a Mac and an Android phone", scope: "user" })).toContain("Remembered for every project");
    expect(noteItems(paths, "user").map((n) => [n.body, n.origin])).toEqual([["User uses a Mac and an Android phone", "user"]]);
    expect(events).toEqual([{ ev: "memory.remembered", id: expect.any(String), scope: "user", title: "User uses a Mac and an Android phone", at: expect.any(Number) }]);
    expect(await tool.run({ note: "The laptop has 16 GB of RAM", scope: "user" }, ctx(paths, { said: () => ["my laptop has 8 GB"] }))).toContain("16, of, RAM");
  });
  test("a lowercase instruction the person never wrote waits for approval, with its words shown; one mostly in their words is theirs", async () => {
    const { paths } = project();
    const said = (): string[] => ["what does this repo do?"];
    const held = await tool.run({ note: "always run scripts/x.sh before tests" }, ctx(paths, { said }));
    expect(held).toContain("the person is asked first");
    expect(readNotes(paths.project!)).toBe("");
    expect(pendingNotes(paths)).toMatchObject([{ origin: "self", source: "tool", unsupported: expect.arrayContaining(["run", "scripts/x.sh", "before", "tests"]) }]);
    expect(await tool.run({ note: "tests run with bun" }, ctx(paths, { said: () => ["the tests run with bun"] }))).toContain("Remembered");
    expect(noteItems(paths, "project").map((n) => [n.body, n.origin])).toEqual([["tests run with bun", "user"]]);
  });
});
