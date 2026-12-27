import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentInfo, EngineEvent, TeamTaskInfo } from "@navvied/protocol";
import { crewScreen, type CrewPort } from "../src/crew-screen.ts";
import { textOf, scripted, FakeLink } from "./providers-helpers.ts";

const agent = (id: string, name: string, over: Partial<AgentInfo> = {}): AgentInfo => ({ id, name, soul: "Reviews pages.", on: false, busy: false, ...over });
const members = [agent("a1", "Rio", { team: "web", leader: true, busy: true, on: true }), agent("a2", "Mia", { team: "web" }), agent("a3", "Ken")];
const task: TeamTaskInfo = { id: "t1", number: 1, subject: "Check the page", status: "pending", blockedBy: [], ready: true };
const feed = [{ at: Date.now(), from: "Mia", to: "you", kind: "plan_approval_request" as const, text: "Change two buttons." }, { at: Date.now(), from: "Rio", to: "Mia", kind: "message" as const, text: "go" }];

const MODELS = [{ id: "m1", name: "Model one", efforts: ["low" as const, "high" as const] }, { id: "m2", name: "Model two" }];
const own = [{ at: 1, from: "you", to: "Ken", kind: "message" as const, text: "Write the notes." }, { at: 2, from: "Ken", to: "you", kind: "answer" as const, text: "Written." }];
const said = [{ at: 1, from: "you", text: "@Rio check the page", mentions: ["Rio"] }, { at: 2, from: "Rio", text: "Mia is on it." }];
const scratch = mkdtempSync(join(tmpdir(), "crew-picture-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

function computer(name?: string, items = members, compare = false) {
  const sent: Record<string, unknown>[] = [];
  const answers: Record<string, EngineEvent> = {
    agents: { ev: "agents", items, teams: items.some((a) => a.team) ? [{ name: "web", leader: "Rio", members: ["Mia", "Rio"] }] : [], models: MODELS },
    "agents.feed": { ev: "agents.feed", items: own },
    "team.conversation": { ev: "team.conversation", team: "web", id: "team:web", items: said },
    plugins: { ev: "plugins", items: [{ id: "s:a", kind: "skill", name: "release-notes", description: "", enabled: true, source: "user" }, { id: "m:x", kind: "mcp", name: "files", description: "", enabled: true, source: "user" }] },
    "team.feed": { ev: "team.feed", team: "web", items: feed },
    "agent.asks": { ev: "agent.asks", items: items.some((a) => a.id === "a2") ? [{ id: "a2", from: "Mia", to: "Rio", kind: "plan", text: "Change two buttons." }] : [] },
    "team.tasks": { ev: "team.tasks", team: "web", items: [task] },
    "memory.pending": { ev: "memory.pending", count: 3, items: [["team", "web"], ["user", undefined], ["team", "ops"]].map(([scope, team], i) => ({ id: `n${i + 1}`, scope, ...(team ? { team } : {}), action: "add", text: `Ship on Fridays ${i + 1}.`, origin: "self", source: "message", at: 1, ...(compare ? { compare: true } : {}) })) } as EngineEvent,
    notice: { ev: "notice", msg: "Done." },
  };
  const followers: { ev: string; on: (e: EngineEvent) => void }[] = [];
  const port: CrewPort = {
    id: name ? "b" : "a", ...(name ? { name } : {}),
    ask: (async (ev: string, ...cmds: Record<string, unknown>[]) => { sent.push(...cmds); return answers[ev]!; }) as never,
    follow: ((ev: string, cmd: Record<string, unknown>, on: (e: EngineEvent) => void) => { sent.push(cmd); const f = { ev, on }; followers.push(f); on(answers[ev]!); return () => { followers.splice(followers.indexOf(f), 1); }; }) as never,
  };
  const push = (e: EngineEvent): void => { for (const f of followers.filter((x) => x.ev === e.ev)) f.on(e); };
  return { port, sent, push, followers, commands: (cmd: string) => sent.filter((c) => c.cmd === cmd) };
}

const run = async (picks: Parameters<typeof scripted>[0], typed: string[] = [], ports = [computer()]) => {
  const t = scripted(picks, typed);
  await crewScreen(t.kit(new FakeLink(() => undefined)), { ports: async () => ports.map((p) => p.port) });
  return { t, ports };
};

describe("/agents", () => {
  test("lists by team with state, names the other computer, and says when one is not reachable", async () => {
    const away = computer("Computer B", [agent("b1", "Ana")]);
    const gone: CrewPort = { name: "Computer C", ask: async () => "Computer C is not reachable." };
    const t = scripted([undefined]);
    await crewScreen(t.kit(new FakeLink(() => undefined)), { ports: async () => [computer().port, away.port, gone] });
    expect(t.shown[0]!.items.map((i) => `${i.label.trim()}|${i.hint ?? ""}`)).toEqual(["Requests|1 waiting", "web team|2 members", "Rio|Leader, Working", "Mia|Idle", "Ken|Idle", "Ana on Computer B|Idle", "Computer C|Not reachable", "Add an agent|", "Stop all agents|", "Activity|Ken answered you"]);
  });

  test("a team opens members, tasks, activity and requests", async () => {
    const { t, ports } = await run([1, "Requests", 0, "Approve", undefined, undefined]);
    expect(t.shown[1]!.items.map((i) => `${i.label}|${i.hint}`)).toEqual(["Requests|1 waiting", "Team memory|1 waiting", "Members|Rio (leader), Mia", "Tasks|1 task", "Activity|Rio messaged Mia", "Conversation|Rio: Mia is on it."]);
    expect(t.shown.find((s) => s.title === "Mia asks to approve a plan")!.frame.body).toEqual(["Change two buttons."]);
    expect(ports[0]!.commands("agent.answer")).toEqual([{ cmd: "agent.answer", id: "a2", accept: true }]);
  });

  test("a task is added with an owner, assigned and given a status, all by choosing", async () => {
    const { t, ports } = await run(["web team", "Tasks", "Add a task", "Mia", "1. Check the page", "Assign", "Rio", "1. Check the page", "Change status", "Completed", undefined, undefined, undefined], ["Check the footer"]);
    expect(ports[0]!.commands("team.task.add")).toEqual([{ cmd: "team.task.add", team: "web", subject: "Check the footer", owner: "a2" }]);
    expect(ports[0]!.commands("team.task.update")).toEqual([{ cmd: "team.task.update", team: "web", number: 1, owner: "a1" }, { cmd: "team.task.update", team: "web", number: 1, status: "completed" }]);
    expect(t.shown.some((s) => textOf(s).includes("Pending, No owner"))).toBe(true);
  });

  test("the newest line of a working member stops it, after asking", async () => {
    const { ports } = await run(["web team", "Activity", 0, "Stop", undefined, undefined]);
    expect(ports[0]!.commands("agent.stop")).toEqual([{ cmd: "agent.stop", id: "a1" }]);
  });

  test("a team note is kept through the memory list", async () => {
    const { ports } = await run(["web team", "Team memory", 0, "Keep", undefined, undefined]);
    expect(ports[0]!.commands("memory.pending").filter((c) => c.action)).toEqual([{ cmd: "memory.pending", action: "accept", id: "n1" }]);
  });

  test("a team note that can be compared offers Compare on your model, or Keep without comparing", async () => {
    const { t, ports } = await run(["web team", "Team memory", 0, "Compare on your model", undefined, undefined], [], [computer(undefined, members, true)]);
    expect(t.shown.find((s) => s.title === "Ship on Fridays 1.")!.items.map((i) => i.label)).toEqual(["Compare on your model", "Keep without comparing", "Dismiss"]);
    expect(ports[0]!.commands("memory.pending").filter((c) => c.action)).toEqual([{ cmd: "memory.pending", action: "compare", id: "n1" }]);
  });

  test("a team lists its own waiting notes, and no other team's", async () => {
    const { t } = await run(["web team", "Team memory", undefined, undefined, undefined]);
    expect(t.shown[1]!.items.find((i) => i.label === "Team memory")!.hint).toBe("1 waiting");
    expect(t.shown.find((s) => s.title === "Team memory")!.items.map((i) => i.label)).toEqual(["Ship on Fridays 1."]);
  });

  test("an agent on another computer is added to the team, listed once, and taken out again", async () => {
    const added = await run(["web team", "Members", "Add a member", "Ana on Computer B", undefined, undefined], [], [computer(), computer("Computer B", [agent("b1", "Ana")])]);
    expect(added.ports[0]!.commands("team.member.add")).toEqual([{ cmd: "team.member.add", team: "web", computer: "b", agent: "b1" }]);
    const leader = computer(undefined, [members[0]!, agent("away:b:b1", "Ana on Computer B", { team: "web" })]);
    const other = computer("Computer B", [agent("b1", "Ana", { team: "web", busy: true }), agent("away:a:a1", "Rio on your computer", { team: "web", leader: true })]);
    const { t } = await run(["web team", "Members", "Ana on Computer B", "Remove from the team", undefined, undefined], [], [leader, other]);
    expect(t.shown[0]!.items.map((i) => `${i.label.trim()}|${i.hint ?? ""}`)).toEqual(["web team|2 members", "Rio|Leader, Working", "Ana on Computer B|Working", "Add an agent|", "Stop all agents|", "Activity|Ken answered you"]);
    expect(leader.commands("team.member.remove")).toEqual([{ cmd: "team.member.remove", team: "web", computer: "b", agent: "b1" }]);
  });

  test("the team conversation shows who said what, and the team is written to from it", async () => {
    const { t, ports } = await run(["web team", "Conversation", "Message the team, @name for one member", undefined, undefined, undefined], ["@Mia look"]);
    expect(t.shown.find((x) => x.title === "Conversation")!.frame.body).toEqual(["You: @Rio check the page", "Rio: Mia is on it."]);
    expect(ports[0]!.commands("team.say")).toEqual([{ cmd: "team.say", team: "web", text: "@Mia look" }]);
    expect(ports[0]!.commands("team.conversation").length).toBe(3);
  });

  test("the team conversation grows on screen as answers are pushed, and stops listening when left", async () => {
    const here = computer();
    const push = (): void => here.push({ ev: "team.conversation", team: "web", id: "team:web", items: [{ at: 3, from: "Mia", text: "Done." }], added: true });
    const { t } = await run(["web team", "Conversation", { label: undefined, before: push }, undefined, undefined], [], [here]);
    expect(t.shown.filter((x) => x.title === "Conversation").at(-1)!.frame.body).toEqual(["You: @Rio check the page", "Rio: Mia is on it.", "Mia: Done."]);
    expect(here.followers).toEqual([]);
  });

  test("the role is shown where the agent is listed", async () => {
    const t = scripted([undefined]);
    await crewScreen(t.kit(new FakeLink(() => undefined)), { ports: async () => [computer(undefined, [agent("a3", "Ken", { role: "Writer" })]).port] });
    expect(t.shown[0]!.items.map((i) => `${i.label.trim()}|${i.hint}`)).toEqual(["Ken|Writer, Idle", "Add an agent|undefined", "Activity|Ken answered you"]);
  });

  test("editing sets every field the web sets, a new team and its leader included", async () => {
    const { t, ports } = await run(["Ken", "Edit", "Role", "Team", "Leads the team", "Folder", "When it finishes", "Works quietly", "Model", "Model one", "Effort", "High", "Plans first", "Skills", "release-notes", undefined, "Save", undefined], ["Writer", "docs", "/work/docs"]);
    expect(t.shown.find((s) => s.title === "Edit")!.items.map((i) => `${i.label}|${i.hint ?? ""}`)).toEqual(["Name|Ken", "Who it is and how it works|Reviews pages.", "Role|", "Picture|", "Team|", "Folder|", "When it finishes|Answers back", "Model|Auto", "Effort|Auto", "Plans first|Off", "Skills|", "Save|"]);
    expect(t.shown.find((s) => s.title === "Effort")!.items.map((i) => i.label)).toEqual(["Auto", "Low", "High"]);
    expect(t.shown.find((s) => s.title === "Skills")!.items.map((i) => `${i.label}|${i.hint}`)).toEqual(["release-notes|Off"]);
    expect(ports[0]!.commands("agent.save")).toEqual([{ cmd: "agent.save", id: "a3", name: "Ken", soul: "Reviews pages.", role: "Writer", skills: ["release-notes"], team: "docs", leader: true, folder: "/work/docs", reply: "silent", model: "m1", effort: "high", plan: true }]);
  });

  test("a picture is chosen by its file and removed, and one over the limit is refused with the engine's words", async () => {
    const small = join(scratch, "ken.png"), big = join(scratch, "big.png");
    writeFileSync(small, PNG);
    writeFileSync(big, Buffer.alloc(300 * 1024));
    const chosen = await run(["Ken", "Edit", "Picture", "Picture", undefined, undefined], [`"${small}"`, big]);
    expect(chosen.ports[0]!.commands("agent.picture.set")).toEqual([{ cmd: "agent.picture.set", id: "a3", data: PNG.toString("base64") }]);
    expect(chosen.t.shown.some((x) => (x.frame.notice ?? []).includes("A picture is at most 256 KB."))).toBe(true);
    const pictured = computer(undefined, [agent("a3", "Ken", { picture: "s1" })]);
    await run(["Ken", "Edit", "Remove the picture", undefined, undefined], [], [pictured]);
    expect(pictured.commands("agent.picture.clear")).toEqual([{ cmd: "agent.picture.clear", id: "a3" }]);
  });

  test("stop all reaches every computer that has an agent on, and says one total with the computers it could not reach", async () => {
    const away = computer("Computer B", [agent("b1", "Ana", { on: true })]);
    const idle = computer("Computer C", [agent("c1", "Lee")]);
    const refusing = computer("Computer D", [agent("d1", "Joe", { on: true })]);
    const ask = refusing.port.ask.bind(refusing.port);
    refusing.port.ask = (async (ev: string, ...cmds: Record<string, unknown>[]) => (ev === "notice" ? "Computer D is not reachable." : ask(ev as never, ...cmds))) as never;
    const gone: CrewPort = { name: "Computer E", ask: async () => "Computer E is not reachable." };
    const t = scripted(["Stop all agents", undefined]);
    await crewScreen(t.kit(new FakeLink(() => undefined)), { ports: async () => [computer().port, away.port, idle.port, refusing.port, gone] });
    expect([away, idle].map((p) => p.commands("agents.stop").length)).toEqual([1, 0]);
    expect(t.shown.at(-1)!.frame.notice).toEqual(["Stopped 2 agents. Not reachable: Computer D, Computer E."]);
  });

  test("the person's own activity lists what agents did outside a team, newest first, and grows as it is pushed", async () => {
    const here = computer();
    const push = (): void => here.push({ ev: "agents.feed", items: [{ at: 3, from: "Ken", to: "you", kind: "message", text: "Need the date." }], added: true });
    const { t } = await run(["Activity", { label: undefined, before: push }, undefined], [], [here]);
    expect(t.shown.filter((x) => x.title === "Activity").at(-1)!.items.map((i) => i.label)).toEqual(["Ken messaged you: Need the date.", "Ken answered you: Written.", "You messaged Ken: Write the notes."]);
    expect(here.followers).toEqual([]);
  });

  test("a new agent is named, then saved from the same form", async () => {
    const { ports } = await run(["Add an agent", "Who it is and how it works", "Save", undefined], ["Zed", "Writes tests."]);
    expect(ports[0]!.commands("agent.save")).toEqual([{ cmd: "agent.save", name: "Zed", soul: "Writes tests.", reply: "answer" }]);
  });

  test("leaving the form without saving changes nothing", async () => {
    const { ports } = await run(["Ken", "Edit", "Role", undefined, undefined], ["Writer"]);
    expect(ports[0]!.commands("agent.save")).toEqual([]);
  });

  test("an agent of this computer is added to the team by saving it into the team", async () => {
    const { t, ports } = await run(["web team", "Members", "Add a member", "Ken", undefined, undefined]);
    expect(t.shown.find((s) => s.title === "Add a member")!.items.map((i) => i.label)).toEqual(["Ken"]);
    expect(ports[0]!.commands("agent.save")).toEqual([{ cmd: "agent.save", id: "a3", name: "Ken", soul: "Reviews pages.", team: "web", leader: false, reply: "answer" }]);
  });
});
