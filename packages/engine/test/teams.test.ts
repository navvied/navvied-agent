import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TeamFeedLine } from "@navvied/protocol";
import { FEED_KEPT, FEED_MOST, TASKS_KEPT, TeamBook, isReady } from "../src/teams.ts";
import { keep, noteItems, pendingNotes, resolvePending } from "../src/memory.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
const teams = (): TeamBook => { const d = mkdtempSync(join(tmpdir(), "navvied-teams-")); dirs.push(d); return new TeamBook(d); };
afterAll(hook("teams removes what it made", async () => { await removeTrees(dirs); }), HOOK_MS);

describe("a team is team.json: its leader and its members by conversation id", () => {
  test("joining writes team.json, one team per agent, one leader per team; leaving takes the agent out", () => {
    const t = teams();
    t.join("web", "c-rio", true);
    t.join("web", "c-mia", false);
    t.join("api", "c-ken", true);
    expect(JSON.parse(readFileSync(join(t.dir, "web", "team.json"), "utf8"))).toEqual({ leader: "c-rio", members: ["c-rio", "c-mia"] });
    expect(t.names()).toEqual(["api", "web"]);
    expect(t.teamOf("c-mia")).toBe("web");
    t.join("api", "c-mia", false);
    expect(t.of("web")).toEqual({ leader: "c-rio", members: ["c-rio"] });
    expect(t.of("api")!.members).toEqual(["c-ken", "c-mia"]);
    t.join("web", "c-ana", true);
    expect(t.of("web")!.leader).toBe("c-ana");
    t.leave("c-ana");
    expect(t.of("web")).toEqual({ members: ["c-rio"] });
  });
  test("a team name that could leave its folder is refused", () => {
    expect(teams().join("../x", "c-rio", false)).toBe("A team name is letters, digits, spaces, _ or -, at most 40.");
  });
});

describe("the team's task list", () => {
  test("tasks are numbered, owned and blocked; a task is ready when nothing it waits on is open", () => {
    const t = teams();
    const a = t.addTask("web", { subject: "Design the page" });
    const b = t.addTask("web", { subject: "Build the page", body: "Use the tokens.", blockedBy: [a.id] });
    expect([a.number, b.number]).toEqual([1, 2]);
    expect(b).toMatchObject({ subject: "Build the page", body: "Use the tokens.", status: "pending", blockedBy: [a.id] });
    expect(isReady(b, t.tasks("web"))).toBe(false);
    expect(t.changeTask("web", 1, (task) => ({ ...task, owner: "c-mia", status: "in_progress" }))).toMatchObject({ owner: "c-mia", status: "in_progress" });
    expect(isReady(b, t.tasks("web"))).toBe(false);
    t.changeTask("web", 1, (task) => ({ ...task, status: "completed" }));
    expect(isReady(t.tasks("web")[1]!, t.tasks("web"))).toBe(true);
    expect(t.changeTask("web", 9, (task) => task)).toBe("There is no task 9 in the web team.");
    expect(t.changeTask("web", 2, () => "Mia may not change task 2.")).toBe("Mia may not change task 2.");
    expect(JSON.parse(readFileSync(join(t.dir, "web", "tasks.json"), "utf8")).length).toBe(2);
  });
});

describe("the team's task list stays bounded", () => {
  test("finished and deleted tasks are dropped oldest first past the bound; open tasks and the newest number always stay", () => {
    const t = teams();
    const task = (number: number, status: string): object => ({ id: `t${number}`, number, subject: `task ${number}`, status, blockedBy: [] });
    mkdirSync(join(t.dir, "web"), { recursive: true });
    writeFileSync(join(t.dir, "web", "tasks.json"), JSON.stringify([task(1, "pending"), task(2, "in_progress"), ...Array.from({ length: TASKS_KEPT }, (_, i) => task(i + 3, i % 2 ? "completed" : "deleted"))]));
    expect(t.addTask("web", { subject: "next" }).number).toBe(TASKS_KEPT + 3);
    const kept = t.tasks("web");
    expect(kept.length).toBe(TASKS_KEPT);
    expect(kept.slice(0, 3).map((x) => x.number)).toEqual([1, 2, 6]);
    expect(kept.at(-1)!.subject).toBe("next");
    t.changeTask("web", TASKS_KEPT + 3, (x) => ({ ...x, status: "completed" }));
    expect(t.addTask("web", { subject: "after" }).number).toBe(TASKS_KEPT + 4);
    expect(t.tasks("web").map((x) => x.number).slice(0, 3)).toEqual([1, 2, 7]);
  });
});

describe("a member's id changes", () => {
  test("replacing an id that is already a member keeps it once, as leader and as task owner", () => {
    const t = teams();
    t.join("web", "away:c-mac:Mia", true);
    t.join("web", "away:c-mac:m1", false, "Mia");
    t.addTask("web", { subject: "x", owner: "away:c-mac:Mia" });
    t.replaceMember("away:c-mac:Mia", "away:c-mac:m1", "Mia");
    expect(t.of("web")).toEqual({ leader: "away:c-mac:m1", members: ["away:c-mac:m1"], names: { "away:c-mac:m1": "Mia" } });
    expect(t.tasks("web")[0]!.owner).toBe("away:c-mac:m1");
  });
});

describe("the team feed", () => {
  test("keeps every line in order with who, to whom, when and the mode", () => {
    const t = teams();
    t.record("web", { at: 1, from: "Rio", to: "Mia", kind: "task_assignment", mode: "auto", text: "Build the page" });
    t.record("web", { at: 2, from: "Mia", to: "Rio", kind: "answer", text: "Done" });
    expect(t.feed("web")).toEqual([{ at: 1, from: "Rio", to: "Mia", kind: "task_assignment", mode: "auto", text: "Build the page" }, { at: 2, from: "Mia", to: "Rio", kind: "answer", text: "Done" }]);
    expect(t.feed("web", 1)).toEqual([{ at: 2, from: "Mia", to: "Rio", kind: "answer", text: "Done" }]);
    expect(readFileSync(join(t.dir, "web", "feed.jsonl"), "utf8").split("\n").filter(Boolean).length).toBe(2);
  });

  test("keeps only the newest lines up to its bound, however long the team lives", () => {
    const t = teams();
    const line = (at: number): TeamFeedLine => ({ at, from: "Rio", to: "Mia", kind: "answer", text: `line ${at}` });
    const lived = FEED_KEPT * 10, written = lived + 3;
    mkdirSync(join(t.dir, "web"), { recursive: true });
    writeFileSync(join(t.dir, "web", "feed.jsonl"), Array.from({ length: lived }, (_, i) => `${JSON.stringify(line(i + 1))}\n`).join(""));
    for (let at = lived + 1; at <= written; at++) t.record("web", line(at));
    const kept = readFileSync(join(t.dir, "web", "feed.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => (JSON.parse(l) as { at: number }).at);
    expect(kept).toEqual(Array.from({ length: FEED_KEPT }, (_, i) => written - FEED_KEPT + 1 + i));
    expect(FEED_KEPT).toBeGreaterThanOrEqual(FEED_MOST);
  });
});

describe("team memory", () => {
  test("one place: a member's note waits in the team's memory.md place until the person accepts it; a refused note is gone", () => {
    const t = teams();
    t.join("web", "c-rio", true);
    t.join("web", "c-mia", false);
    const paths = { user: join(t.dir, "..", "memory.md"), project: join(t.dir, "..", "p", ".navvied", "memory.md"), team: t.memoryFile(t.teamOf("c-mia")!) };
    expect(paths.team).toBe(join(t.dir, "web", "memory.md"));
    const member = { today: "2026-12-24", origin: "self" as const };
    expect(keep(paths, { action: "add", scope: "team", text: "Deploys go out at 5." }, member)).toContain("the person is asked first");
    expect(keep(paths, { action: "add", scope: "team", text: "Lunch is at noon." }, member)).toContain("the person is asked first");
    expect(existsSync(paths.team)).toBe(false);
    const [deploys, lunch] = pendingNotes(paths);
    expect(resolvePending(paths, deploys!.id, true, "2026-12-24")).toContain("Remembered for the team");
    resolvePending(paths, lunch!.id, false, "2026-12-24");
    expect(pendingNotes(paths)).toEqual([]);
    expect(noteItems(paths, "team").map((n) => n.body)).toEqual(["Deploys go out at 5."]);
    expect(readFileSync(paths.team, "utf8")).toContain("Deploys go out at 5.");
  });
});
