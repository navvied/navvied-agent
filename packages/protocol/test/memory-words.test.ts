import { expect, test } from "bun:test";
import { MEMORY_PLACE_WORDS, memoryGroups, type MemoryNote } from "../src/index.ts";

const note = (id: string, scope: MemoryNote["scope"], tags: string[] = []): MemoryNote => ({ id, scope, date: "2026-12-24", text: id, origin: "user", title: id, body: id, kind: "note", tags, status: "active", uses: 0 });

test("notes are grouped by their place, then by their first tag, in the order the engine lists them; untagged notes lead their place", () => {
  const groups = memoryGroups([note("a", "project", ["build"]), note("b", "user"), note("c", "project"), note("d", "project", ["style", "build"]), note("e", "project", ["build"]), note("f", "user", ["devices"])]);
  expect(groups.map((g) => [g.scope, g.tag, g.items.map((n) => n.id)])).toEqual([
    ["project", undefined, ["c"]], ["project", "build", ["a", "e"]], ["project", "style", ["d"]],
    ["user", undefined, ["b"]], ["user", "devices", ["f"]],
  ]);
  expect(memoryGroups([])).toEqual([]);
});

test("notes committed in the project's files are a group of their own, under one heading for every screen", () => {
  const groups = memoryGroups([note("a", "project"), { ...note("b", "project"), inFiles: true }, note("c", "user")]);
  expect(groups.map((g) => [g.heading, g.items.map((n) => n.id)])).toEqual([["This project", ["a"]], ["Notes in this project's files", ["b"]], ["You", ["c"]]]);
});

test("every place has its word", () => {
  expect(MEMORY_PLACE_WORDS).toEqual({ conversation: "This conversation", team: "Team", folder: "This folder", path: "Files", local: "Private", project: "This project", computer: "This computer", user: "You" });
});

test("a record's line says where it shows, when, who kept it and how often it was used; its places to move to include Files where the project is", async () => {
  const { memoryMeta, memoryTargets, memoryKinds, memoryVersionText, memoryDay, commaList } = await import("../src/index.ts");
  expect(memoryMeta({ ...note("a", "project"), author: "navvied, 2026-12-24", uses: 1 })).toBe("For this project, 2026-12-24, By navvied, used 1 time");
  expect(memoryMeta(note("a", "user"))).toBe("For you, 2026-12-24");
  expect(memoryTargets(["conversation", "local", "project", "computer", "user"])).toEqual(["conversation", "path", "user", "computer", "project", "local"]);
  expect(memoryTargets(["user"])).toEqual(["user"]);
  expect(memoryKinds("skill")).toEqual(["skill", "note", "instruction", "user", "lesson"]);
  expect(memoryVersionText({ at: 0, title: "Tabs", body: "Use tabs", tags: [] })).toBe("Tabs: Use tabs");
  expect(memoryDay(Date.UTC(2026, 11, 23, 23))).toBe("2026-12-23");
  expect(commaList(" a, b,,a ")).toEqual(["a", "b"]);
});

test("a version lost in a conflict says how it was lost and when, and what bringing it back does", async () => {
  const { memoryVersionLine, memoryRestoreWord } = await import("../src/index.ts");
  const at = Date.UTC(2026, 11, 24, 9);
  expect(memoryVersionLine({ at, title: "a", body: "a", tags: [], lost: "changed" })).toBe("Replaced elsewhere, 2026-12-24");
  expect(memoryVersionLine({ at, title: "a", body: "a", tags: [], lost: "forgotten" })).toBe("Forgotten elsewhere, 2026-12-24");
  expect(memoryVersionLine({ at: 0, title: "a", body: "a", tags: [], lost: "kept" })).toBe("Changed elsewhere after you forgot it");
  expect(memoryVersionLine({ at, title: "a", body: "a", tags: [] })).toBe("2026-12-24");
  expect([memoryRestoreWord("changed"), memoryRestoreWord("forgotten"), memoryRestoreWord("kept")]).toEqual(["Bring back", "Bring back", "Forget"]);
});

test("a retired note says it is retired and where it was kept, and comes back with the same word a lost version does", async () => {
  const { memoryRetiredLine, MEMORY_BRING_BACK } = await import("../src/index.ts");
  expect(memoryRetiredLine({ id: "ab12cd", scope: "project", file: "/w/m.md", title: "a", body: "a" })).toBe("Retired, for this project");
  expect(memoryRetiredLine({ id: "ab12cd", scope: "user", file: "/c/m.md", title: "a", body: "a" })).toBe("Retired, for you");
  expect(MEMORY_BRING_BACK).toBe("Bring back");
});

test("the place filter and its words are one list for the web and the terminal, in the place order, only for places the conversation has", async () => {
  const { memoryPlaceChoices, memoryPlaceWord, memoryUndoneText, MEMORY_WHERE } = await import("../src/index.ts");
  expect(memoryPlaceChoices(["user", "conversation", "project"])).toEqual([["all", "All"], ["conversation", "This conversation"], ["user", "You"], ["project", "This project"]]);
  expect([memoryPlaceWord("all"), memoryPlaceWord("local"), MEMORY_WHERE]).toEqual(["All", "Private", "Where"]);
  expect(memoryUndoneText("Uses a Mac")).toBe("Undone: Uses a Mac");
});

test("a waiting change says what accepting it does and where it came from, in one line for the web and the terminal", async () => {
  const { memoryPendingLine, memoryUnsupportedLine } = await import("../src/index.ts");
  const base = { origin: "self" as const, source: "tool" as const };
  expect((["add", "replace", "forget", "retire"] as const).map((action) => memoryPendingLine({ ...base, action }))).toEqual(["From a tool", "Change. From a tool", "Forget. From a tool", "Retire. From a tool"]);
  expect(memoryPendingLine({ action: "add", origin: "user", source: "message", n: 3 })).toBe("From your message 3");
  expect(memoryPendingLine({ action: "add", origin: "user", source: "message" })).toBe("From your messages");
  expect(memoryPendingLine({ action: "replace", origin: "web" })).toBe("Change. From a web page");
  expect(memoryPendingLine({ action: "add", origin: "self", source: "file" })).toBe("From a file");
  expect(memoryUnsupportedLine(["BlueStacks", "Pixel"])).toBe("Not in your messages: BlueStacks, Pixel");
});

test("what waits offers comparing on the person's model only when the engine says it can; Keep without comparing is the plain accept", async () => {
  const { pendingChoices } = await import("../src/index.ts");
  expect(pendingChoices({})).toEqual([{ label: "Keep", action: "accept" }, { label: "Dismiss", action: "reject" }]);
  expect(pendingChoices({ compare: true })).toEqual([{ label: "Compare on your model", action: "compare" }, { label: "Keep without comparing", action: "accept" }, { label: "Dismiss", action: "reject" }]);
});

test("a waiting skill change is answered by skill.review: compare asks for the comparison, keep and dismiss accept or refuse", async () => {
  const { skillReviewCommand, waitingSkills } = await import("../src/index.ts");
  expect(skillReviewCommand("c1", "compare")).toEqual({ cmd: "skill.review", id: "c1", compare: true });
  expect(skillReviewCommand("c1", "accept")).toEqual({ cmd: "skill.review", id: "c1", accept: true });
  expect(skillReviewCommand("c1", "reject")).toEqual({ cmd: "skill.review", id: "c1", accept: false });
  expect(waitingSkills([{ id: "c1", kind: "change", name: "notes", summary: "patch notes", compare: true }, { id: "trust:x", kind: "trust", name: "x", summary: "x" }]).map((c) => c.id)).toEqual(["c1"]);
});
