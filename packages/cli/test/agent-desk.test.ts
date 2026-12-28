import { afterAll, describe, expect, spyOn, test } from "bun:test";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AgentProfiles, TeamBook, agentMessage, keep, noteItems, pendingNotes, type AgentRequest } from "@navvied/engine";
import { AGENT_MOST_HOPS, type EngineEvent, type PromptFrom } from "@navvied/protocol";
import { AGENTS_FOLDER, ANSWERS_KEPT, ANSWER_KEPT_MS, CARRIED_FILE, NOT_REACHABLE_SAID, REMOTE_WAITS_MOST, AgentDesk, carryOldAgents, offlineDesk, NOT_WAKEABLE_HERE, PERSON_CALLER, offlineHost, teamsOf, type Away, type AwayMessage, type AwayRequest, type AwaySaid, type DeskParts, type Caller, type Conversation, type RunningAgent } from "../src/agent-desk.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";
import { until } from "./helpers.ts";
import { memoryPathsFor } from "../src/memory-ui.ts";

const dirs: string[] = [];
afterAll(hook("agent desk removes what it made", async () => { await removeTrees(dirs); }), HOOK_MS);

const SETTLED_ASKS_BEFORE = 200;
const failedTo = (what: string): never => { throw new Error(what); };
const profilesIn = (p: AgentProfiles): [string, string][] => p.ids().map((id) => p.profile(id)!).sort((a, b) => a.name.localeCompare(b.name)).map((a) => [a.id, a.name]);
type Carried = { profiles: AgentProfiles; teams: TeamBook; conversations: Conversation[] };
const carry = (r: Carried, failed: (what: string) => void, named: (conversation: string, name: string) => void, profiles = r.profiles, logged: (what: string) => void = () => undefined): void => carryOldAgents({ profiles, teams: r.teams, conversations: (ids) => r.conversations.filter((c) => ids.includes(c.id)), named, failed, logged });
const f = (from: string, kind: string, body: string, team?: string): string => agentMessage({ from, kind, ...(team ? { team } : {}) }, body);

interface Fields { id?: string; name: string; soul: string; team?: string; leader?: boolean; plan?: boolean; reply?: "answer" | "silent" | { forward: string }; effort?: "low" }

function rig(busy = (_name: string): boolean => false, conversations: Conversation[] = [], host?: "offline", opened: string[] = [], away?: Away, waitMs?: number, extra: Pick<DeskParts, "now" | "stateRetryMs" | "noted" | "answersKept" | "gone"> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "navvied-desk-")); dirs.push(dir);
  const profiles = new AgentProfiles(join(dir, "agents")), teams = new TeamBook(join(dir, "teams"));
  let next = 0;
  const ensure = (id: string, title: string): void => { if (!conversations.some((c) => c.id === id)) conversations.push({ id, title }); };
  const add = (a: Fields): { id: string; name: string } => {
    const n = ++next, id = a.id ?? `conversation-${n}`;
    ensure(id, a.name);
    desk.conversationsChanged();
    const r = desk.save({ ...a, id });
    if (!r.ok) throw new Error(r.error);
    return r.value;
  };
  const renamed = (): void => { desk.conversationsChanged(); };
  const prompts = new Map<string, string[]>(), planned = new Map<string, boolean[]>();
  const titles: [string, string][] = [];
  const cancelled: string[] = [], started: { name: string; model?: string; effort?: string }[] = [];
  const turnCancels: [string, string][] = [];
  const stopped: string[] = [], toPerson: string[] = [], said: EngineEvent[] = [], senders = new Map<string, string[]>(), origins = new Map<string, PromptFrom[]>();
  const running = (name: string): RunningAgent => ({ prompt: (text, plan, from) => { prompts.set(name, [...prompts.get(name) ?? [], text]); planned.set(name, [...planned.get(name) ?? [], plan]); senders.set(name, [...senders.get(name) ?? [], from.name]); origins.set(name, [...origins.get(name) ?? [], from]); }, stop: (cancel) => { stopped.push(name); if (cancel) cancelled.push(name); }, busy: () => busy(name) });
  const memory = (conversation: string) => memoryPathsFor(join(dir, "work"), dir, conversation);
  const desk = new AgentDesk({
    profiles, teams, memory, conversations: () => conversations, say: (e) => said.push(e), ...(away ? { away } : {}), ...(waitMs ? { waitMs } : {}), ...extra, named: (id, name) => { titles.push([id, name]); ensure(id, name); },
    host: host === "offline" ? offlineHost : {
      start: (agent): RunningAgent => { started.push({ name: agent.name, ...(agent.model ? { model: agent.model } : {}), ...(agent.effort ? { effort: agent.effort } : {}) }); prompts.set(agent.name, prompts.get(agent.name) ?? []); return running(agent.name); },
      toPerson: (text) => toPerson.push(text),
      attached: (id) => (opened.includes(id) ? running(id) : undefined),
      turnOf: (id) => { const c = conversations.find((x) => x.id === id); return c ? { title: c.title ?? "Untitled conversation", running: c.running === true } : undefined; },
      cancel: (id, kind) => { turnCancels.push([id, kind]); },
    },
  });
  const as = (who: string | Caller) => {
    const control = desk.controlFor(typeof who === "string" ? { id: who, person: false } : who);
    const act = (r: AgentRequest): string => { const out = control.act(r); if (typeof out !== "string") throw new Error("this act goes to another computer: use actAway"); return out; };
    const actAway = async (r: AgentRequest): Promise<string> => control.act(r);
    return {
      act,
      actAway,
      list: () => act({ action: "list" }),
      message: (to: string, text: string) => act({ action: "message", to, text }),
      wake: (to: string) => act({ action: "wake", to }),
      stop: (to: string) => act({ action: "stop", to }),
      assign: (to: string, text: string) => act({ action: "assign", to, text }),
    };
  };
  return { profiles, teams, memory, add, renamed, conversations, desk, as, person: as(PERSON_CALLER), prompts, planned, senders, origins, titles, stopped, cancelled, started, turnCancels, toPerson, said, changes: () => said.filter((e) => e.ev === "agents").length };
}

describe("agents on and off", () => {
  test("the person's screen Stop cancels a running conversation by its id, in Agent or Chat, holding nothing afterwards; a second Stop before the turn ends is already off", () => {
    const r = rig(() => false, [{ id: "s1", title: "Fix the footer", running: true }, { id: "s2", title: "Quiet" }]);
    expect(r.desk.screenStop("s1", "agent")).toBe("Fix the footer is off.");
    expect(r.desk.screenStop("s1", "agent")).toBe("Fix the footer is already off.");
    expect(r.desk.screenStop("s1", "chat")).toBe("Fix the footer is off.");
    expect(r.desk.screenStop("s2", "agent")).toBe("Quiet is already off.");
    expect(r.desk.screenStop("gone", "agent")).toBe("That conversation is gone.");
    expect(r.turnCancels).toEqual([["s1", "agent"], ["s1", "chat"]]);
    expect(r.desk.view().items.find((a) => a.id === "s1")).toMatchObject({ on: true });
    r.desk.turnChanged("s1", true);
    expect(r.desk.screenStop("s1", "agent")).toBe("Fix the footer is off.");
    expect(r.desk.stopEvery()).toBe("No agent is on.");
  });

  test("every conversation is an agent the Agents tool can stop, wake or wait on, within the rights: a leader may not touch a conversation outside its team, the person's own conversation may", async () => {
    const r = rig((name) => name === "s9", [{ id: "s9", title: "Mia", running: true }, { id: "s1", title: "JOKO" }], undefined, ["s9", "s1"]);
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    for (const caller of [rio.id, { id: "s1", person: true }] as const) {
      const as = r.as(caller);
      if (caller === rio.id) for (const action of ["stop", "wake", "close"] as const) expect(as.act({ action, to: "Mia" })).toBe(`Rio may not ${action} Mia: only the person, or Mia's own leader, can.`);
    }
    expect([r.cancelled, r.stopped, r.turnCancels]).toEqual([[], [], []]);
    expect(r.as({ id: "s1", person: true }).act({ action: "stop", to: "Mia" })).toBe("Mia is off.");
    expect([...r.stopped, ...r.turnCancels.map(([id]) => id)]).toContain("s9");
  });

  test("a wait only looks: it attaches nothing, hands over no queued message, leaves nothing on for Stop all, and answers when the turn ends", async () => {
    let working = true;
    const convs: Conversation[] = [{ id: "conversation-2", title: "Mia", running: true }];
    const r = rig((name) => working && name === "conversation-2", convs, undefined, ["conversation-2"], undefined, 60_000);
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = r.add({ name: "Mia", soul: "y", team: "web" });
    r.profiles.post(mia.id, { from: "you", to: "Mia", text: "queued", thread: "t1", hop: 1, reply: false, kind: "message" });
    const waited = r.as(rio.id).actAway({ action: "wait", to: "Mia" });
    expect(r.prompts.get("conversation-2")).toBeUndefined();
    expect(r.desk.stopEvery()).toBe("No agent is on.");
    expect(r.cancelled).toEqual([]);
    working = false; convs[0] = { id: "conversation-2", title: "Mia" };
    r.desk.turnChanged(mia.id, true);
    expect(await waited).toBe("Mia finished.");
    expect(r.profiles.take(mia.id).map((m) => m.text)).toEqual(["queued"]);
  });

  test("the answer a wait hears goes only to a caller with rights over the agent; a still-working reply lists tasks only to it or a team member", async () => {
    let working = false;
    const r = rig((name) => (working && name === "Mia") || name === "Rio", [], undefined, [], undefined, 60_000);
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = r.add({ name: "Mia", soul: "y", team: "web" });
    const ken = r.add({ name: "Ken", soul: "z" });
    r.person.wake("Mia");
    r.as(rio.id).assign("Mia", "check the page");
    working = true;
    const byLeader = r.as(rio.id).actAway({ action: "wait", to: "Mia" }), byOther = r.as(ken.id).actAway({ action: "wait", to: "Mia" });
    r.desk.turnEnded(mia.id, "my bank pin is 1234");
    expect([await byLeader, await byOther]).toEqual(["Mia finished: my bank pin is 1234", "Mia finished."]);
    const slow = rig((name) => name === "Mia", [], undefined, [], undefined, 1);
    const leader = slow.add({ name: "Rio", soul: "x", team: "web", leader: true });
    slow.add({ name: "Mia", soul: "y", team: "web" });
    const outsider = slow.add({ name: "Ken", soul: "z" });
    slow.person.wake("Mia");
    slow.as(leader.id).assign("Mia", "check the page");
    expect(await slow.as(leader.id).actAway({ action: "wait", to: "Mia" })).toBe("Mia is still working. Its tasks: 1. check the page (pending).");
    expect(await slow.as(outsider.id).actAway({ action: "wait", to: "Mia" })).toBe("Mia is still working.");
  });

  test("a leader's stop cancels only a turn an agent message started; an agent that stops itself ends after its current turn", () => {
    const r = rig((name) => name === "Mia");
    r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = r.add({ name: "Mia", soul: "y", team: "web" });
    r.person.wake("Mia");
    expect(r.as({ id: "s1", person: true }).stop("Mia")).toBe("Mia is off.");
    expect([r.stopped, r.cancelled]).toEqual([["Mia"], []]);
    r.person.wake("Mia");
    r.person.message("Mia", "work");
    expect(r.as(mia.id).stop("Mia")).toBe("You stop when this turn ends.");
    expect(r.stopped).toEqual(["Mia"]);
    r.desk.turnEnded(mia.id, "done");
    expect(r.stopped).toEqual(["Mia", "Mia"]);
  });

  test("waking starts the agent's conversation and hands it what waited; stopping ends it; every change is told", () => {
    const r = rig();
    const rio = r.add({ name: "Rio", soul: "Leads the web team.", team: "web", leader: true });
    const mia = r.add({ name: "Mia", soul: "Reviews pages.", team: "web" });
    r.profiles.post(mia.id, { from: "you", to: "Mia", text: "check the login page", thread: "t1", hop: 1, reply: false, kind: "message", team: "web" });
    expect(r.person.wake("Mia")).toBe("Mia is on.");
    expect(r.person.wake("Mia")).toBe("Mia is already on.");
    expect(r.prompts.get("Mia")).toEqual([f("you", "message", "check the login page", "web")]);
    expect(r.as(rio.id).stop("Mia")).toBe("Asked Mia to stop; Mia answers with approve or refuse.");
    expect(r.person.stop("Mia")).toBe("Mia is off.");
    expect(r.stopped).toEqual(["Mia"]);
    expect(r.changes()).toBeGreaterThanOrEqual(2);
    expect(r.desk.view().items.map((a) => [a.name, a.on])).toEqual([["Rio", false], ["Mia", false]]);
  });
  test("a team message reaches every member, on or off; an unknown name is said with the names there are", () => {
    const r = rig();
    r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    r.add({ name: "Mia", soul: "y", team: "web" });
    r.person.wake("Rio");
    expect(r.person.message("web", "deploy at 5")).toBe("Sent to the web team: Mia, Rio.");
    expect(r.prompts.get("Rio")).toEqual([f("you", "message", "deploy at 5", "web")]);
    r.person.wake("Mia");
    expect(r.prompts.get("Mia")).toEqual([f("you", "message", "deploy at 5", "web")]);
    expect(r.person.message("Zed", "hi")).toBe("There is no agent or team called Zed. The agents are: Rio, Mia.");
  });
});

describe("rights", () => {
  test("a leader controls its own team only, a member controls nobody, the person everyone; a member that outlives its leader refuses its asks", () => {
    const r = rig();
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = r.add({ name: "Mia", soul: "y", team: "web" });
    r.add({ name: "Ken", soul: "z", team: "api" });
    expect(r.as(rio.id).assign("Ken", "x")).toBe("Rio may not assign Ken: only the person, or Ken's own leader, can.");
    expect(r.as(mia.id).wake("Rio")).toBe("Mia may not wake Rio: only the person, or Rio's own leader, can.");
    expect(r.as(rio.id).assign("Mia", "review the login page")).toBe("Mia has task 1 and is on.");
    expect(r.prompts.get("Mia")).toEqual([f("Rio", "task_assignment", "Task 1: review the login page", "web")]);
    r.teams.join("web", mia.id, true);
    expect(r.as(rio.id).assign("Mia", "more")).toBe("Rio may not assign Mia: only the person, or Mia's own leader, can.");
    expect(r.person.stop("Rio")).toBe("Rio is already off.");
  });
});

describe("answers", () => {
  test("the answer to a message goes back to who sent it, once; to the person it is shown in the main conversation", () => {
    const r = rig();
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = r.add({ name: "Mia", soul: "y", team: "web" });
    r.person.wake("Rio"); r.person.wake("Mia");
    r.as(rio.id).message("Mia", "is the page done?");
    r.desk.turnEnded(mia.id, "Yes, merged.");
    expect(r.prompts.get("Rio")).toEqual([f("Mia", "answer", "Yes, merged.", "web")]);
    r.desk.turnEnded(rio.id, "Thanks.");
    expect(r.prompts.get("Mia")).toEqual([f("Rio", "message", "is the page done?", "web")]);
    r.person.message("Rio", "status?");
    r.desk.turnEnded(rio.id, "All green.");
    expect(r.toPerson).toEqual(["Rio answered: All green."]);
  });
  test("silent sends nothing back; forward passes the answer on; a thread stops at the most hops", () => {
    const r = rig();
    const a = r.add({ name: "Ana", soul: "x", reply: { forward: "Bo" } });
    const b = r.add({ name: "Bo", soul: "y", reply: { forward: "Ana" } });
    const s = r.add({ name: "Sil", soul: "z", reply: "silent" });
    for (const n of ["Ana", "Bo", "Sil"]) r.person.wake(n);
    r.person.message("Sil", "do it");
    r.desk.turnEnded(s.id, "done");
    expect(r.toPerson).toEqual([]);
    r.person.message("Ana", "start");
    for (let i = 0; i < AGENT_MOST_HOPS + 3; i++) r.desk.turnEnded(i % 2 === 0 ? a.id : b.id, `round ${i}`);
    const passed = (r.prompts.get("Ana")!.length - 1) + r.prompts.get("Bo")!.length;
    expect(passed).toBe(AGENT_MOST_HOPS - 1);
  });
});

describe("a busy agent", () => {
  test("keeps messages in order and takes the next only when its turn ends, so each answer goes to the right sender", () => {
    let working = true;
    const r = rig(() => working);
    const mia = r.add({ name: "Mia", soul: "y" });
    const ken = r.add({ name: "Ken", soul: "z" });
    const rio = r.add({ name: "Rio", soul: "x" });
    for (const n of ["Mia", "Ken", "Rio"]) r.person.wake(n);
    r.as(ken.id).message("Mia", "first");
    r.as(rio.id).message("Mia", "second");
    expect(r.prompts.get("Mia")).toEqual([]);
    working = false;
    r.desk.turnEnded(mia.id, "the person's own turn");
    expect(r.prompts.get("Mia")).toEqual([f("Ken", "message", "first")]);
    r.desk.turnEnded(mia.id, "answer one");
    expect(r.prompts.get("Ken")).toEqual([f("Mia", "answer", "answer one")]);
    expect(r.prompts.get("Mia")).toEqual([f("Ken", "message", "first"), f("Rio", "message", "second")]);
    r.desk.turnEnded(mia.id, "answer two");
    expect(r.prompts.get("Rio")).toEqual([f("Mia", "answer", "answer two")]);
  });
});

describe("where agents cannot wake", () => {
  test("a message or a task still waits in the inbox, and waking says why it cannot", () => {
    const r = rig(undefined, [], "offline");
    const mia = r.add({ name: "Mia", soul: "y" });
    expect(r.person.wake("Mia")).toBe(NOT_WAKEABLE_HERE);
    expect(r.person.message("Mia", "hello")).toBe(`Mia is off: ${NOT_WAKEABLE_HERE}`);
    expect(r.person.assign("Mia", "review the README")).toBe(`Mia has the task. ${NOT_WAKEABLE_HERE}`);
    expect(r.profiles.take(mia.id).map((m) => [m.text, m.kind])).toEqual([["hello", "message"], ["review the README", "task_assignment"]]);
  });
});

describe("a conversation is an agent", () => {
  test("every conversation is an agent under its title; one given a soul keeps its title; an agent added before its first message is its new conversation, listed too", () => {
    const r = rig(undefined, [{ id: "s1", title: "FARHAN" }, { id: "s2", title: "JOKO" }, { id: "s3" }]);
    r.add({ id: "s2", name: "Joko", soul: "Writes tests." });
    r.add({ id: "s9", name: "Rio", soul: "Leads." });
    expect(r.desk.view().items.map((a) => [a.id, a.name, a.soul])).toEqual([["s1", "FARHAN", ""], ["s2", "JOKO", "Writes tests."], ["s3", "Untitled conversation", ""], ["s9", "Rio", "Leads."]]);
    expect(r.person.list()).toContain("FARHAN: off");
  });
  test("the person's open conversation speaks as that agent, with the person's rights, and the answer comes back into it", () => {
    const r = rig(undefined, [{ id: "s1", title: "FARHAN" }, { id: "s2", title: "JOKO" }], undefined, ["s2"]);
    const joko = r.as({ id: "s2", person: true });
    expect(joko.message("farhan", "check the logs")).toBe("Sent to FARHAN.");
    expect(joko.wake("FARHAN")).toBe("FARHAN is already on.");
    expect(r.prompts.get("FARHAN")).toEqual([f("JOKO", "message", "check the logs")]);
    r.desk.turnEnded("s1", "Logs are clean.");
    expect(r.prompts.get("s2")).toEqual([f("FARHAN", "answer", "Logs are clean.")]);
    expect(r.senders.get("FARHAN")).toEqual(["JOKO"]);
    expect(r.senders.get("s2")).toEqual(["FARHAN"]);
    expect(r.toPerson).toEqual([]);
    expect(r.person.wake("JOKO")).toBe("JOKO is already on.");
    r.desk.turnEnded("s2", "the person's own turn");
    expect(r.prompts.get("FARHAN")).toEqual([f("JOKO", "message", "check the logs")]);
  });
  test("two agents that talk do not loop: a message to the one being answered is the answer, sent once, and a talk going back and forth ends after the most hops", () => {
    const r = rig(undefined, [{ id: "s-fiki", title: "FIKI" }, { id: "s-diki", title: "DIKI" }], undefined, ["s-fiki", "s-diki"]);
    expect(r.as("s-fiki").message("DIKI", "what is your secret color?")).toBe("Sent to DIKI.");
    expect(r.as("s-diki").message("FIKI", "my secret color is BLUE")).toBe("Sent to FIKI.");
    r.desk.turnEnded("s-diki", "I told FIKI my secret color is BLUE.");
    expect(r.prompts.get("s-fiki")).toEqual([f("DIKI", "answer", "my secret color is BLUE")]);
    let said = "", turns = 0;
    for (; turns < 3 * AGENT_MOST_HOPS && !said.includes("back and forth"); turns++) {
      const [from, to] = turns % 2 ? ["s-diki", "FIKI"] : ["s-fiki", "DIKI"];
      said = r.as(from).message(to, `nothing new, round ${turns}`);
      r.desk.turnEnded(from, `round ${turns} done`);
    }
    expect(said).toContain("back and forth");
    expect(turns).toBeLessThanOrEqual(AGENT_MOST_HOPS);
  });

  test("asked as a model asks it, with the name the list gave and a greeting to wake with, a conversation on this computer gets the message, and can be woken and stopped like any agent", async () => {
    const away: Away = { list: async () => [], names: async () => new Map(), here: async () => "Ana's MacBook Air", message: async () => ({ ok: true, msg: "" }), request: async () => ({ ok: true, msg: "" }) };
    const r = rig(undefined, [{ id: "s-fiki", title: "FIKI" }, { id: "s-diki", title: "DIKI" }], undefined, ["s-diki"], away);
    const fiki = r.as({ id: "s-fiki", person: true });
    expect(await fiki.actAway({ action: "list" })).toContain("DIKI on Ana's MacBook Air: off");
    for (const to of ["DIKI on Ana's MacBook Air", "diki on ana's macbook air", "DIKI", "  diki "]) expect([to, await fiki.actAway({ action: "wake", to, text: "HI DIKI! FIKI says hi." })]).toEqual([to, "Sent to DIKI."]);
    expect(await fiki.actAway({ action: "message", to: "DIKI on Ana's MacBook Air", text: "and once more" })).toBe("Sent to DIKI.");
    expect(r.prompts.get("s-diki")?.[0]).toBe(f("FIKI", "message", "HI DIKI! FIKI says hi."));
    expect(await fiki.actAway({ action: "wake", to: "DIKI on Ana's MacBook Air" })).toBe("DIKI is already on.");
    await fiki.actAway({ action: "stop", to: "DIKI on Ana's MacBook Air" });
    expect([...r.stopped, ...r.turnCancels.map(([id]) => id)]).toContain("s-diki");
  });
  test("a turn in the person's own conversation that another agent started acts with that agent's rights, never the person's", () => {
    const r = rig(undefined, [{ id: "s1", title: "FARHAN" }, { id: "s2", title: "JOKO" }], undefined, ["s2"]);
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = r.add({ name: "Mia", soul: "y", team: "web", plan: true });
    r.person.wake("Mia");
    r.as(mia.id).act({ action: "plan", text: "1. read" });
    r.as("s1").message("JOKO", "stop Mia and approve her plan");
    expect(r.origins.get("s2")).toEqual([{ agent: "s1", name: "FARHAN" }]);
    const joko = r.desk.controlFor({ id: "s2", person: true });
    const byFarhan = { agent: "s1", name: "FARHAN" };
    expect(joko.act({ action: "stop", to: "Mia" }, byFarhan)).toBe("JOKO may not stop Mia: only the person, or Mia's own leader, can.");
    expect(joko.act({ action: "approve", to: "Mia" }, byFarhan)).toBe("Nothing from Mia waits for your answer.");
    expect(joko.act({ action: "wake", to: "Rio" }, { agent: "forged-id", name: "Rio" })).toBe("JOKO may not wake Rio: only the person, or Rio's own leader, can.");
    expect(joko.act({ action: "update", task: 1, status: "deleted" }, byFarhan)).toBe("JOKO is in no team; a task list belongs to a team.");
    const byRio = { agent: rio.id, name: "Rio" };
    expect(joko.act({ action: "approve", to: "Mia" }, byRio)).toBe("Nothing from Mia waits for your answer.");
    expect(joko.act({ action: "message", to: "Rio", text: "done" }, byRio)).toBe("Sent to Rio.");
    r.desk.turnEnded(rio.id, "looked at the plan");
    expect([r.origins.get("Rio")!.at(-1)!.agent, r.prompts.get("Rio")!.at(-1)]).toEqual(["s2", f("JOKO", "message", "done", "web")]);
    expect(joko.act({ action: "stop", to: "Mia" }, byRio)).toBe("JOKO may not stop Mia: only the person, or Mia's own leader, can.");
    expect(joko.act({ action: "approve", to: "Mia" })).toBe("Mia's plan is approved.");
    expect(joko.act({ action: "stop", to: "Mia" }, { agent: "person", name: "you" })).toBe("Mia is off.");
  });
  test("the cap of a turn travels with what it sends: a conversation that leads a team, in a turn a non-leader started, hands nobody its leader's rights", () => {
    const r = rig(undefined, [{ id: "s2", title: "JOKO" }, { id: "s3", title: "MIA" }], undefined, ["s2", "s3"]);
    r.desk.save({ id: "s2", name: "JOKO", team: "web", leader: true });
    r.add({ name: "Ken", soul: "k", team: "web" });
    const rio = r.add({ name: "Rio", soul: "x" });
    const joko = r.desk.controlFor({ id: "s2", person: true }), mia = r.desk.controlFor({ id: "s3", person: true });
    expect(joko.act({ action: "message", to: "MIA", text: "wake Ken" }, { agent: rio.id, name: "Rio" })).toBe("Sent to MIA.");
    const capped = r.origins.get("s3")!.at(-1)!;
    expect(capped).toEqual({ agent: "s2", name: "JOKO", caps: [rio.id] });
    expect(mia.act({ action: "wake", to: "Ken" }, capped)).toBe("MIA may not wake Ken: only the person, or Ken's own leader, can.");
    expect(mia.act({ action: "wake", to: "Ken" }, { agent: "s2", name: "JOKO" })).toBe("MIA may not wake Ken: only the person, or Ken's own leader, can.");
    expect(mia.act({ action: "wake", to: "Ken" }, { agent: "person", name: "you" })).toBe("Ken is on.");
  });
  test("a team leader's turn in a member's own conversation asks the member to stop like any leader, never stops it directly", () => {
    const r = rig(undefined, [{ id: "s3", title: "MIA" }], undefined, ["s3"]);
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    r.desk.save({ id: "s3", name: "MIA", team: "web" });
    r.person.wake("MIA");
    expect(r.desk.controlFor({ id: "s3", person: true }).act({ action: "stop", to: "MIA" }, { agent: rio.id, name: "Rio" })).toBe("Asked MIA to stop; MIA answers with approve or refuse.");
    expect(r.stopped).toEqual([]);
    expect(r.origins.get("MIA")!.at(-1)).toEqual({ agent: rio.id, name: "Rio", caps: ["s3"] });
    expect((r.said.filter((e) => e.ev === "agent.asks").at(-1) as { items: unknown[] }).items).toEqual([{ id: rio.id, from: "Rio", to: "MIA", kind: "stop" }]);
    expect(r.desk.controlFor({ id: "s3", person: true }).act({ action: "approve", to: "Rio" }, { agent: rio.id, name: "Rio" })).toBe("Nothing from Rio waits for your answer.");
    expect(r.desk.controlFor({ id: "s3", person: true }).act({ action: "approve", to: "Rio" })).toBe("You approved Rio's stop; you stop when this turn ends.");
  });
  test("a message kept from before senders were recorded never acts with the person's rights; the person's own message does", () => {
    const r = rig(undefined, [{ id: "s2", title: "JOKO" }], undefined, ["s2"]);
    r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = r.add({ name: "Mia", soul: "y", team: "web" });
    r.profiles.post(mia.id, { from: "Ken", to: "Mia", text: "old", thread: "t0", hop: 1, reply: false });
    r.person.wake("Mia");
    r.person.message("JOKO", "from the person");
    const [kept] = r.origins.get("Mia")!, [mine] = r.origins.get("s2")!;
    expect(kept!.agent).not.toBe("person");
    expect(mine).toEqual({ agent: "person", name: "you" });
    const joko = r.desk.controlFor({ id: "s2", person: true });
    expect(joko.act({ action: "stop", to: "Mia" }, kept)).toBe("JOKO may not stop Mia: only the person, or Mia's own leader, can.");
    expect(joko.act({ action: "stop", to: "Mia" }, mine)).toBe("Mia is off.");
  });
  test("a team is its members, read from team.json, with its leader", () => {
    expect(teamsOf([{ id: "a", name: "Rio", soul: "", team: "web", leader: true }, { id: "b", name: "Mia", soul: "", team: "web" }])).toEqual([{ name: "web", leader: "Rio", members: ["Mia", "Rio"] }]);
    const r = rig();
    r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    expect(r.desk.view().items).toMatchObject([{ name: "Rio", team: "web", leader: true }]);
  });
});

describe("agents kept by the earlier release", () => {
  test("an agent with its own hidden conversation becomes that conversation, named after the agent; its team moves to team.json; once", () => {
    const r = rig();
    const old = join(r.profiles.dir, "ab12cd34");
    mkdirSync(old, { recursive: true });
    writeFileSync(join(old, "AGENT.md"), "---\nname: Rio\nteam: web\nleader: true\n---\n\nLeads.\n");
    writeFileSync(join(old, "session"), "old-conversation\n");
    const named: [string, string][] = [];
    carry(r, failedTo, (c, n) => named.push([c, n]));
    carry(r, failedTo, (c, n) => named.push([c, n]));
    expect(named).toEqual([["old-conversation", "Rio"]]);
    expect(profilesIn(r.profiles)).toEqual([["old-conversation", "Rio"]]);
    expect(existsSync(join(r.profiles.dir, "old-conversation", "session"))).toBe(false);
    expect(readFileSync(join(r.profiles.dir, "old-conversation", "AGENT.md"), "utf8")).not.toContain("team:");
    expect(r.teams.of("web")).toEqual({ leader: "old-conversation", members: ["old-conversation"] });
  });
  test("old free-text team names are carried over as valid names, one per old name; of several old leaders the first by name leads, as before", () => {
    const r = rig();
    const old = (id: string, name: string, team: string, leader = false): void => { const dir = join(r.profiles.dir, id); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "AGENT.md"), `---\nname: ${name}\nteam: ${team}\n${leader ? "leader: true\n" : ""}---\n\nWorks.\n`); };
    old("rio00001", "Rio", "Web Team!", true);
    old("mia00002", "Mia", "Web Team!", true);
    old("ken00003", "Ken", "web/ui");
    old("ana00004", "Ana", "web:ui");
    old("zed00005", "Zed", "!!!");
    old("bob00006", "Bob", "x".repeat(60));
    old("joe00007", "Joe", "web");
    const failed: string[] = [];
    carry(r, (what) => failed.push(what), () => undefined);
    expect(failed).toEqual([]);
    expect(r.teams.names()).toEqual(["Web Team", "team", "web", "web-ui", "web-ui-2", "x".repeat(40)]);
    expect(r.teams.of("Web Team")).toEqual({ leader: "mia00002", members: ["mia00002", "rio00001"] });
    expect(r.teams.of("web-ui")).toEqual({ members: ["ken00003"] });
    expect(r.teams.of("web-ui-2")).toEqual({ members: ["ana00004"] });
    expect(r.teams.of("team")).toEqual({ members: ["zed00005"] });
    expect(r.teams.of("web")).toEqual({ members: ["joe00007"] });
    expect(r.profiles.ids().every((id) => !readFileSync(join(r.profiles.dir, id, "AGENT.md"), "utf8").includes("team:"))).toBe(true);
  });
  test("an old agent whose conversation already has a folder is merged into it: the conversation's memory stays, both inboxes are kept, the link goes last", () => {
    const r = rig();
    const old = join(r.profiles.dir, "ab12cd34"), there = join(r.profiles.dir, "old-conversation");
    mkdirSync(old, { recursive: true }); mkdirSync(there, { recursive: true });
    writeFileSync(join(old, "AGENT.md"), "---\nname: Rio\n---\n\nLeads.\n");
    writeFileSync(join(old, "session"), "old-conversation\n");
    writeFileSync(join(old, "inbox.jsonl"), `${JSON.stringify({ from: "Mia", to: "Rio", text: "old", thread: "t1", hop: 1, reply: false })}\n`);
    writeFileSync(join(there, "memory.md"), "the conversation's notes\n");
    writeFileSync(join(there, "inbox.jsonl"), `${JSON.stringify({ from: "Ken", to: "Rio", text: "new", thread: "t2", hop: 1, reply: false })}\n`);
    const named: [string, string][] = [];
    carry(r, failedTo, (c, n) => named.push([c, n]));
    expect(named).toEqual([["old-conversation", "Rio"]]);
    expect(profilesIn(r.profiles)).toEqual([["old-conversation", "Rio"]]);
    expect(readFileSync(join(there, "memory.md"), "utf8")).toBe("the conversation's notes\n");
    expect(r.profiles.take("old-conversation").map((m) => m.text)).toEqual(["new", "old"]);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(join(there, "session"))).toBe(false);
  });
  test("an old agent whose conversation is already another agent stays an agent of its own, told once, with no link left; a folder that cannot be moved stays as it was and startup goes on", () => {
    const r = rig();
    const old = join(r.profiles.dir, "ab12cd34"), taken = join(r.profiles.dir, "old-conversation");
    mkdirSync(old, { recursive: true }); mkdirSync(taken, { recursive: true });
    writeFileSync(join(old, "AGENT.md"), "---\nname: Rio\n---\n\nLeads.\n");
    writeFileSync(join(old, "session"), "old-conversation\n");
    writeFileSync(join(taken, "AGENT.md"), "---\nname: Joko\n---\n");
    const failed: string[] = [];
    carry(r, (what) => failed.push(what), () => undefined);
    carry(r, (what) => failed.push(what), () => undefined);
    expect(profilesIn(r.profiles)).toEqual([["old-conversation", "Joko"], ["ab12cd34", "Rio"]]);
    expect(existsSync(join(old, "session"))).toBe(false);
    expect(failed).toEqual(["Rio could not become its conversation old-conversation: that conversation is already the agent Joko. Rio stays an agent of its own."]);
    const moving = join(r.profiles.dir, "cd34ef56");
    mkdirSync(moving, { recursive: true });
    writeFileSync(join(moving, "AGENT.md"), "---\nname: Ana\n---\n");
    writeFileSync(join(moving, "session"), "ana-conversation\n");
    const locked = new (class extends AgentProfiles { override adopt(): boolean { throw new Error("EBUSY: resource busy or locked"); } })(r.profiles.dir);
    const said: string[] = [];
    rmSync(join(r.profiles.dir, CARRIED_FILE));
    expect(() => carry(r, (what) => said.push(what), () => undefined, locked)).not.toThrow();
    expect(said).toEqual(["Ana could not become its conversation ana-conversation: EBUSY: resource busy or locked"]);
    expect(readFileSync(join(moving, "session"), "utf8")).toBe("ana-conversation\n");
    expect(readFileSync(join(moving, "AGENT.md"), "utf8")).toContain("name: Ana");
  });
  test("a file both folders have is kept inside the conversation's folder under the old agent's name, and nothing is left behind", () => {
    const r = rig();
    const old = join(r.profiles.dir, "ab12cd34"), there = join(r.profiles.dir, "old-conversation");
    mkdirSync(old, { recursive: true }); mkdirSync(there, { recursive: true });
    writeFileSync(join(old, "AGENT.md"), "---\nname: Rio\n---\n");
    writeFileSync(join(old, "session"), "old-conversation\n");
    writeFileSync(join(old, "memory.md"), "the agent's notes\n");
    writeFileSync(join(there, "memory.md"), "the conversation's notes\n");
    writeFileSync(join(there, "ab12cd34-memory.md"), "kept from before\n");
    mkdirSync(join(old, "pictures")); writeFileSync(join(old, "pictures", "a.png"), "png");
    mkdirSync(join(there, "pictures")); writeFileSync(join(there, "pictures", "b.png"), "png");
    carry(r, failedTo, () => undefined);
    expect(readFileSync(join(there, "memory.md"), "utf8")).toBe("the conversation's notes\n");
    expect(readFileSync(join(there, "ab12cd34-memory.md"), "utf8")).toBe("kept from before\n");
    expect(readFileSync(join(there, "ab12cd34-2-memory.md"), "utf8")).toBe("the agent's notes\n");
    expect(readFileSync(join(there, "ab12cd34-pictures", "a.png"), "utf8")).toBe("png");
    expect(existsSync(old)).toBe(false);
  });
  test("a merge that fails part-way puts back what it moved, so both folders are as they were", () => {
    const r = rig();
    const old = join(r.profiles.dir, "ab12cd34"), there = join(r.profiles.dir, "old-conversation");
    mkdirSync(old, { recursive: true }); mkdirSync(there, { recursive: true });
    writeFileSync(join(old, "AGENT.md"), "---\nname: Rio\n---\n");
    writeFileSync(join(old, "session"), "old-conversation\n");
    writeFileSync(join(old, "a-notes.md"), "a\n");
    writeFileSync(join(old, "z-picture"), "z\n");
    writeFileSync(join(old, "inbox.jsonl"), `${JSON.stringify({ from: "Mia", to: "Rio", text: "old", thread: "t1", hop: 1, reply: false })}\n`);
    writeFileSync(join(there, "inbox.jsonl"), `${JSON.stringify({ from: "Ken", to: "Rio", text: "new", thread: "t2", hop: 1, reply: false })}\n`);
    const before = (dir: string): string[] => readdirSync(dir).sort().map((n) => `${n}:${readFileSync(join(dir, n), "utf8")}`);
    const [oldBefore, thereBefore] = [before(old), before(there)];
    const failing = new (class extends AgentProfiles { protected override moved(from: string, to: string): void { if (to.endsWith("AGENT.md")) throw new Error("EBUSY: resource busy or locked"); super.moved(from, to); } })(r.profiles.dir);
    const said: string[] = [];
    carry(r, (what) => said.push(what), () => undefined, failing);
    expect(said).toEqual(["Rio could not become its conversation old-conversation: EBUSY: resource busy or locked"]);
    expect(before(old)).toEqual(oldBefore);
    expect(before(there)).toEqual(thereBefore);
    const stuck = new (class extends AgentProfiles { protected override moved(from: string, to: string): void { if (to.endsWith("AGENT.md")) throw new Error("EBUSY: resource busy or locked"); if (to.endsWith("a-notes.md") && to.startsWith(old)) throw new Error("EACCES: permission denied"); super.moved(from, to); } })(r.profiles.dir);
    const told: string[] = [];
    carry(r, (what) => told.push(what), () => undefined, stuck);
    expect(told).toEqual([`Rio could not become its conversation old-conversation: EBUSY: resource busy or locked; putting back ${join(there, "a-notes.md")} failed: EACCES: permission denied`]);
  });
  test("a run with no program behind it carries the old agents into named conversations once, the same way the program does", () => {
    const place = mkdtempSync(join(tmpdir(), "navvied-old-desk-")), sessions = join(place, "state", "sessions");
    const add = (id: string, name: string): string => { const dir = join(place, AGENTS_FOLDER, id); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "AGENT.md"), `---\nname: ${name}\nteam: web\n---\n`); return dir; };
    add("mia00002", "Mia");
    writeFileSync(join(add("rio00001", "Rio"), "session"), "old-conversation\n");
    const desk = offlineDesk(place, sessions);
    expect(desk.view().teams).toEqual([{ name: "web", members: ["Mia", "Rio"] }]);
    expect(desk.view().items.map((a) => [a.id, a.name])).toEqual([["mia00002", "Mia"], ["old-conversation", "Rio"]]);
    expect(existsSync(join(place, AGENTS_FOLDER, "rio00001"))).toBe(false);
    expect(JSON.parse(readFileSync(join(place, "state", "sessions-meta.json"), "utf8")).titles).toEqual({ "mia00002": "Mia", "old-conversation": "Rio" });
    add("ken00003", "Ken");
    expect(offlineDesk(place, sessions).view().items.map((a) => a.name)).toEqual(["Mia", "Rio"]);
    rmSync(place, { recursive: true, force: true });
  });
});

describe("teams equal to the best", () => {
  test("a plan-first member works in plan mode, sends its plan to its leader, and leaves plan mode only when the team leader approves", () => {
    const r = rig();
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = r.add({ name: "Mia", soul: "y", team: "web", plan: true });
    r.person.wake("Rio");
    r.as(rio.id).assign("Mia", "fix the login page");
    expect(r.planned.get("Mia")).toEqual([true]);
    expect(r.as(mia.id).act({ action: "plan", text: "1. read 2. fix", mode: "plan" })).toBe("Your plan went to Rio. Change no files until Rio approves it.");
    expect(r.prompts.get("Rio")).toEqual([f("Mia", "plan_approval_request", "Plan to approve or refuse: 1. read 2. fix", "web")]);
    expect(r.as(mia.id).act({ action: "approve", to: "Rio" })).toBe("Nothing from Rio waits for your answer.");
    expect(r.as(rio.id).act({ action: "refuse", to: "Mia", text: "add a test first" })).toBe("Mia's plan is refused.");
    r.desk.turnEnded(mia.id, "planned");
    expect(r.prompts.get("Mia")!.at(-1)).toBe(f("Rio", "plan_approval_response", "Your plan is refused: add a test first", "web"));
    expect(r.planned.get("Mia")!.at(-1)).toBe(true);
    r.as(mia.id).act({ action: "plan", text: "1. test 2. fix" });
    expect(r.as(rio.id).act({ action: "approve", to: "Mia" })).toBe("Mia's plan is approved.");
    r.desk.turnEnded(mia.id, "waiting");
    expect(r.prompts.get("Mia")!.at(-1)).toBe(f("Rio", "plan_approval_response", "Your plan is approved.", "web"));
    expect(r.planned.get("Mia")!.at(-1)).toBe(false);
  });
  test("a member's team note waits; the team's leader answers it with approve or refuse and its id, nobody else; the person answers through the same path; the feed says who decided", () => {
    const r = rig();
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = r.add({ name: "Mia", soul: "y", team: "web" });
    const ken = r.add({ name: "Ken", soul: "z", team: "web" });
    const member = { today: "2026-12-24", origin: "self" as const };
    expect(keep(r.memory(mia.id), { action: "add", scope: "team", text: "Deploys go out at 5." }, member)).toContain("the person is asked first");
    keep(r.memory(mia.id), { action: "add", scope: "team", text: "Lunch is at noon." }, member);
    keep(r.memory(mia.id), { action: "add", scope: "conversation", text: "Mia likes tabs." }, { ...member, stage: true });
    const [deploys, lunch] = pendingNotes(r.memory(rio.id)).filter((n) => n.scope === "team");
    const own = pendingNotes(r.memory(mia.id)).find((n) => n.scope === "conversation")!;
    expect(r.as(rio.id).act({ action: "tasks" })).toContain(`Team notes waiting for you:\n${deploys!.id}: Deploys go out at 5.\n${lunch!.id}: Lunch is at noon.`);
    expect(r.as(ken.id).act({ action: "tasks" })).not.toContain("waiting for you");
    expect(r.as(ken.id).act({ action: "approve", to: deploys!.id })).toBe("Only the web team's leader or the person answers a team note.");
    expect(r.as(rio.id).act({ action: "approve", to: own.id })).not.toContain("Remembered");
    expect(r.as(rio.id).act({ action: "approve", to: deploys!.id })).toContain("Remembered for the team");
    expect(r.desk.decideNote(PERSON_CALLER, r.memory(mia.id), lunch!.id, false, "2026-12-24")).toBe("Dropped.");
    expect(noteItems(r.memory(ken.id), "team").map((n) => n.body)).toEqual(["Deploys go out at 5."]);
    expect(pendingNotes(r.memory(mia.id)).map((n) => n.scope)).toEqual(["conversation"]);
    expect(r.teams.feed("web").filter((l) => l.kind === "memory").map((l) => [l.from, l.text])).toEqual([["Rio", "accepted: Deploys go out at 5."], ["you", "refused: Lunch is at noon."]]);
  });
  test("the person sees every team's waiting notes with the team's name, and answers one from a conversation in no team", () => {
    const r = rig();
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const ana = r.add({ name: "Ana", soul: "y", team: "ops", leader: true });
    const ken = r.add({ name: "Ken", soul: "z" });
    const member = { today: "2026-12-24", origin: "self" as const };
    keep(r.memory(rio.id), { action: "add", scope: "team", text: "Pages are checked on a phone first." }, member);
    keep(r.memory(ana.id), { action: "add", scope: "team", text: "Backups run at night." }, member);
    const waiting = r.desk.teamPending();
    expect(waiting.map((n) => [n.team, n.text]).sort()).toEqual([["ops", "Backups run at night."], ["web", "Pages are checked on a phone first."]]);
    const ops = waiting.find((n) => n.team === "ops")!;
    expect(r.desk.decideNote(PERSON_CALLER, r.memory(ken.id), ops.id, true, "2026-12-24")).toContain("Remembered for the team");
    expect(r.desk.teamPending().map((n) => n.team)).toEqual(["web"]);
    expect(r.teams.feed("ops").filter((l) => l.kind === "memory").map((l) => [l.from, l.text])).toEqual([["you", "accepted: Backups run at night."]]);
  });
  test("a leader's stop is a request the member approves or refuses; the person's stop is immediate", () => {
    const r = rig();
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = r.add({ name: "Mia", soul: "y", team: "web" });
    r.person.wake("Rio"); r.person.wake("Mia");
    r.as(rio.id).stop("Mia");
    expect(r.prompts.get("Mia")).toEqual([f("Rio", "stop_request", "Asks you to stop. Answer with approve or refuse.", "web")]);
    expect(r.as(mia.id).act({ action: "refuse", to: "Rio", text: "almost done" })).toBe("You refused Rio's stop.");
    expect(r.prompts.get("Rio")).toEqual([f("Mia", "stop_refused", "Refused to stop: almost done", "web")]);
    r.desk.turnEnded(mia.id, "x");
    r.desk.turnEnded(rio.id, "ok");
    r.as(rio.id).stop("Mia");
    expect(r.as(mia.id).act({ action: "approve", to: "Rio" })).toBe("You approved Rio's stop; you stop when this turn ends.");
    expect(r.stopped).toEqual([]);
    r.desk.turnEnded(mia.id, "bye");
    expect(r.stopped).toEqual(["Mia"]);
    expect(r.prompts.get("Rio")!.at(-1)).toBe(f("Mia", "stop_approved", "Approved your stop.", "web"));
  });
  test("the team task list: add with an owner and blockers, take only when ready, update by the task owner, the team leader or the person", () => {
    const r = rig();
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = r.add({ name: "Mia", soul: "y", team: "web" });
    const ken = r.add({ name: "Ken", soul: "z", team: "web" });
    r.add({ name: "Ana", soul: "w" });
    const lead = r.as(rio.id);
    expect(lead.act({ action: "add", text: "Design the page\nUse the tokens." })).toBe("Task 1 is on the web team's list.");
    expect(lead.act({ action: "add", text: "Build the page", after: [1] })).toBe("Task 2 is on the web team's list.");
    expect(r.as(mia.id).act({ action: "take", task: 2 })).toBe("Task 2 waits on task 1.");
    expect(r.as(mia.id).act({ action: "take", task: 1 })).toBe("You have task 1.");
    expect(r.as(ken.id).act({ action: "take", task: 1 })).toBe("Task 1 belongs to Mia.");
    expect(r.as(ken.id).act({ action: "update", task: 1, status: "completed" })).toBe("Only Mia, the web team's leader or the person can change task 1.");
    expect(r.as(mia.id).act({ action: "update", task: 1, status: "completed" })).toBe("Task 1 is completed.");
    expect(r.as(ken.id).act({ action: "tasks" })).toBe("1. Design the page (completed, Mia)\n2. Build the page (pending, ready)");
    expect(r.as(rio.id).act({ action: "update", task: 2, to: "Ken" })).toBe("Task 2 is pending, Ken's.");
    expect(r.person.act({ action: "tasks", to: "web" })).toContain("2. Build the page (pending, ready, Ken)");
    expect(r.as(r.desk.find("Ana")!.id).act({ action: "tasks" })).toBe("Ana is in no team; a task list belongs to a team.");
    expect(r.said.filter((e) => e.ev === "team.tasks").length).toBeGreaterThanOrEqual(5);
    expect(r.desk.tasks("web").map((t) => [t.number, t.ready])).toEqual([[1, false], [2, true]]);
  });
  test("every agent-to-agent action is a line of the team feed: who, to whom, when and the mode", () => {
    const r = rig();
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    r.add({ name: "Mia", soul: "y", team: "web" });
    r.person.wake("Mia");
    r.as(rio.id).act({ action: "message", to: "Mia", text: "status?", mode: "auto" });
    r.desk.turnEnded(r.desk.find("Mia")!.id, "fine");
    const feed = r.teams.feed("web").map(({ at, ...l }) => { expect(at).toBeGreaterThan(0); return l; });
    expect(feed).toEqual([{ from: "you", to: "Mia", kind: "wake" }, { from: "Rio", to: "Mia", kind: "message", mode: "auto", text: "status?" }, { from: "Mia", to: "Rio", kind: "answer", text: "fine" }, { from: "Mia", to: "Rio", kind: "wake", text: "woken to answer Mia" }]);
    expect(r.said.filter((e) => e.ev === "team.feed").length).toBe(4);
  });
  test("in the team conversation @Name reaches that member, no mention reaches the team leader, and answers come back with the member's name", () => {
    const r = rig();
    r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = r.add({ name: "Mia", soul: "y", team: "web" });
    r.person.wake("Rio"); r.person.wake("Mia");
    expect(r.desk.teamSay("web", "@mia check the login page")).toBe("Sent to Mia.");
    expect(r.desk.teamSay("web", "who is free?")).toBe("Sent to Rio.");
    expect(r.prompts.get("Mia")).toEqual([f("you", "message", "@mia check the login page", "web")]);
    expect(r.prompts.get("Rio")).toEqual([f("you", "message", "The team conversation so far:\nyou: @mia check the login page\n\nwho is free?", "web")]);
    r.desk.turnEnded(mia.id, "On it.");
    expect(r.toPerson).toEqual(["Mia answered: On it."]);
    expect(r.teams.feed("web").slice(-1)).toMatchObject([{ from: "Mia", to: "you", kind: "answer", text: "On it." }]);
    expect(r.desk.teamSay("api", "hi")).toBe("There is no team called api.");
  });
  test("each member keeps its own model and effort; the host is handed the profile", () => {
    const r = rig();
    r.add({ name: "Mia", soul: "y", effort: "low" });
    let started: unknown;
    const desk = new AgentDesk({ profiles: r.profiles, teams: r.teams, conversations: () => r.conversations, say: () => undefined, host: { start: (a) => { started = a; return NOT_WAKEABLE_HERE; }, toPerson: () => undefined } });
    desk.controlFor(PERSON_CALLER).act({ action: "wake", to: "Mia" });
    expect(started).toMatchObject({ name: "Mia", effort: "low" });
  });
});

describe("a stop keeps what the agent was handed", () => {
  test("the message in progress and the queued ones wait in the inbox for the next wake, in order; a wait on it answers at once", async () => {
    let working = false;
    const r = rig((name) => working && name === "Mia", [], undefined, [], undefined, 60_000);
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = r.add({ name: "Mia", soul: "y", team: "web" });
    r.person.wake("Mia");
    r.person.message("Mia", "one");
    working = true;
    r.person.message("Mia", "two");
    r.as(rio.id).message("Mia", "three");
    const waited = r.as(rio.id).actAway({ action: "wait", to: "Mia" });
    expect(r.person.stop("Mia")).toBe("Mia is off.");
    expect(await waited).toBe("Mia stopped before it finished.");
    working = false;
    expect(r.person.wake("Mia")).toBe("Mia is on.");
    expect(r.prompts.get("Mia")).toEqual([f("you", "message", "one", "web"), f("you", "message", "You were stopped part-way through this. Check what is already done before you go on.\n\none", "web")]);
    r.desk.turnEnded(mia.id, "did one");
    r.desk.turnEnded(mia.id, "did two");
    expect(r.prompts.get("Mia")!.slice(2)).toEqual([f("you", "message", "two", "web"), f("Rio", "message", "three", "web")]);
  });
  test("an approved stop at the end of a turn keeps the queued messages; stopping everything keeps every agent's too", () => {
    let working = false;
    const r = rig(() => working);
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = r.add({ name: "Mia", soul: "y", team: "web" });
    r.person.wake("Rio"); r.person.wake("Mia");
    r.as(rio.id).stop("Mia");
    working = true;
    r.person.message("Mia", "after the stop");
    r.as(mia.id).act({ action: "approve", to: "Rio" });
    working = false;
    r.desk.turnEnded(mia.id, "bye");
    expect(r.stopped).toEqual(["Mia"]);
    expect(r.profiles.take(mia.id).map((m) => m.text)).toEqual(["after the stop"]);
    working = true;
    r.person.wake("Mia");
    r.person.message("Mia", "queued");
    r.desk.stopAll();
    expect(r.profiles.take(mia.id).map((m) => m.text)).toEqual(["queued"]);
  });
});

describe("open requests", () => {
  test("a repeated stop request is one card and one message", () => {
    const r = rig();
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    r.add({ name: "Mia", soul: "y", team: "web" });
    r.person.wake("Rio"); r.person.wake("Mia");
    expect(r.as(rio.id).stop("Mia")).toBe("Asked Mia to stop; Mia answers with approve or refuse.");
    expect(r.as(rio.id).stop("Mia")).toBe("Mia has not answered your stop request yet.");
    const asks = (r.said.filter((e) => e.ev === "agent.asks").at(-1) as { items: unknown[] }).items;
    expect(asks).toEqual([{ id: rio.id, from: "Rio", to: "Mia", kind: "stop" }]);
    expect(r.prompts.get("Mia")).toEqual([f("Rio", "stop_request", "Asks you to stop. Answer with approve or refuse.", "web")]);
  });
});

describe("agents on the account's other computers", () => {
  const names = new Map([["c-mac", "Mac"], ["c-hp", "HP"], ["c-pc", "PC"], ["c-here", "Here"]]);
  test("are listed with their computer; one that cannot be reached keeps its last state as not reachable; same names are told apart; a message goes to the right computer", async () => {
    let reachable = true;
    const sent: unknown[] = [];
    const away: Away = {
      list: async () => [
        { id: "c-mac", name: "Mac", reachable: true, items: [{ id: "m1", name: "JOKO", on: true, busy: false }] },
        { id: "c-hp", name: "HP", reachable, items: reachable ? [{ id: "h1", name: "Ana", on: false, busy: false }] : [] },
        { id: "c-pc", name: "PC", reachable: false, items: [] },
      ],
      names: async () => names,
      here: async () => "Here",
      message: async (computer, m) => { sent.push([computer, m]); return { ok: true, msg: `Sent to ${({ m1: "JOKO", h1: "Ana" } as Record<string, string>)[m.to]}.` }; },
      request: async () => ({ ok: false, msg: "no" }),
    };
    const r = rig(undefined, [{ id: "s1", title: "JOKO" }], undefined, [], away);
    expect(await r.person.actAway({ action: "list" })).toBe("JOKO on Here: off\nJOKO on Mac: on\nAna on HP: off\nPC: not reachable");
    reachable = false;
    expect(await r.person.actAway({ action: "list" })).toBe("JOKO on Here: off\nJOKO on Mac: on\nAna on HP: not reachable\nPC: not reachable");
    const joko = r.as({ id: "s1", person: true });
    expect(await joko.actAway({ action: "message", to: "joko on mac", text: "hi" })).toBe("Sent to JOKO.");
    expect(await joko.actAway({ action: "message", to: "Ana", text: "hello" })).toBe("Sent to Ana.");
    expect(await joko.actAway({ action: "message", to: "JOKO", text: "self" })).toBe("Sent to JOKO.");
    expect(await joko.actAway({ action: "message", to: "Zed", text: "x" })).toBe("There is no agent or team called Zed. The agents are: JOKO, JOKO on Mac, Ana on HP.");
    expect(sent).toEqual([["c-mac", { to: "m1", from: "JOKO", sender: "s1", thread: expect.any(String), text: "hi", hop: 1 }], ["c-hp", { to: "h1", from: "JOKO", sender: "s1", thread: expect.any(String), text: "hello", hop: 1 }]]);
  });

  function pair(waitMs?: number, hereConversations: Conversation[] = [], opened = hereConversations.map((c) => c.id), answersKept?: number) {
    const clock = { at: 1_000_000 }, noted: string[] = [];
    const extra: Pick<DeskParts, "now" | "stateRetryMs" | "noted" | "answersKept"> = { now: () => clock.at, stateRetryMs: [0, 0], noted: (what) => { noted.push(what); }, ...(answersKept ? { answersKept } : {}) };
    const desks = new Map<string, ReturnType<typeof rig>>(), lost = new Set<string>(), hooks: { before?: (m: AwayMessage) => AwaySaid | undefined; request?: AwaySaid; hold?: (q: AwayRequest) => Promise<void> | undefined; listGate?: Promise<void>; states?: (AwaySaid | Error)[] } = {};
    const awayFrom = (here: string): Away => ({
      list: async () => {
        const seen = [...desks].filter(([id]) => id !== here).map(([id, d]) => ({ id, name: names.get(id)!, reachable: true, items: d.desk.view().items.filter((a) => !a.id.startsWith("away:")).map((a) => ({ id: a.id, name: a.name, on: a.on, busy: a.busy })) }));
        await hooks.listGate;
        return seen;
      },
      names: async () => names,
      here: async () => names.get(here),
      message: async (computer, m) => {
        const forced = hooks.before?.(m);
        if (forced) { await Promise.resolve(); return forced; }
        const said = await desks.get(computer)!.desk.receive(m, here);
        return lost.has(m.kind ?? "message") ? { ok: false, msg: `${names.get(computer)}${NOT_REACHABLE_SAID}`, delivery: "unknown" } : said;
      },
      request: async (computer, q) => {
        await hooks.hold?.(q);
        const planned = q.action === "state" ? hooks.states?.shift() : undefined;
        if (planned instanceof Error) throw planned;
        return planned ?? hooks.request ?? desks.get(computer)!.desk.remote(q, here);
      },
    });
    const here = rig(undefined, hereConversations, undefined, opened, awayFrom("c-here"), waitMs, extra), mac = rig(undefined, [], undefined, [], awayFrom("c-mac"), waitMs, extra);
    desks.set("c-here", here); desks.set("c-mac", mac);
    return { here, mac, lost, hooks, clock, noted };
  }

  test("wake and stop by name reach an agent of the account on another computer that is in no team; that computer applies its own rights, and the feed records the request", async () => {
    const { here, mac } = pair(60_000);
    const ken = here.add({ name: "Ken", soul: "k" });
    mac.add({ name: "Ana", soul: "z" });
    expect(await here.person.actAway({ action: "wake", to: "Ana" })).toBe("you on Here may not wake Ana: only the person, or Ana's own leader, can.");
    expect(await here.person.actAway({ action: "stop", to: "ana on mac" })).toBe("you on Here may not stop Ana: only the person, or Ana's own leader, can.");
    expect(await here.as(ken.id).actAway({ action: "wake", to: "Ana" })).toBe("Ken may not wake Ana on Mac: only the person, or Ana on Mac's own leader, can.");
    expect(await here.person.actAway({ action: "wake", to: "Zed" })).toBe("There is no agent or team called Zed. The agents are: Ken, Ana on Mac.");
    expect(here.teams.feed(undefined).map((l) => [l.from, l.to, l.kind, l.text])).toEqual([["you", "Ana on Mac", "wake", "refused: you on Here may not wake Ana: only the person, or Ana's own leader, can."], ["you", "Ana on Mac", "stop", "refused: you on Here may not stop Ana: only the person, or Ana's own leader, can."]]);
  });

  test("a helper's report on another computer is delivered once: when the wait has handed it over, the same answer arriving later is refused and never reaches its leader again", async () => {
    const { here, mac, hooks } = pair(60_000);
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = mac.add({ name: "Mia", soul: "y" });
    await here.desk.teamMember(true, "web", "c-mac", mia.id);
    here.person.message("Rio", "lead the check");
    await here.as(rio.id).actAway({ action: "assign", to: "Mia on Mac", text: "check the page" });
    const late: AwayMessage[] = [];
    hooks.before = (m) => (m.reply ? (late.push(m), { ok: true, msg: "" }) : undefined);
    const waited = here.as(rio.id).actAway({ action: "wait", to: "Mia on Mac" });
    await new Promise((settled) => setImmediate(settled));
    mac.desk.turnEnded(mia.id, "The page is fine.");
    expect(await waited).toBe("Mia finished: The page is fine.");
    expect(late).toHaveLength(1);
    expect(await here.desk.receive(late[0]!, "c-mac")).toEqual({ ok: false, msg: "That answer belongs to no question this computer asked." });
    here.desk.turnEnded(rio.id, "checked");
    expect(here.prompts.get("Rio")).toEqual([f("you", "message", "lead the check", "web")]);
  });

  test("a wait's report takes off its leader's queue only the answer from the agent it waited on, never another agent's answer in the same thread", async () => {
    const { here, mac, hooks } = pair(60_000);
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    here.add({ name: "Ken", soul: "k" });
    const mia = mac.add({ name: "Mia", soul: "y" });
    await here.desk.teamMember(true, "web", "c-mac", mia.id);
    here.person.message("Rio", "lead the check");
    const fixed = spyOn(crypto, "randomBytes").mockImplementation(((n: number) => Buffer.alloc(n, 7)) as typeof crypto.randomBytes);
    try { here.as(rio.id).message("Ken", "status?"); } finally { fixed.mockRestore(); }
    here.desk.turnEnded(here.desk.find("Ken")!.id, "all fine");
    hooks.request = { ok: true, msg: "Mia finished: The page is fine.", report: `${"07".repeat(16)}:2` };
    expect(await here.as(rio.id).actAway({ action: "wait", to: "Mia on Mac" })).toBe("Mia finished: The page is fine.");
    here.desk.turnEnded(rio.id, "checked");
    expect(here.prompts.get("Rio")).toEqual([f("you", "message", "lead the check", "web"), f("Ken", "answer", "all fine", "web")]);
  });

  test("each report in a thread has its round: an answer handed to the running turn covers only its own round, and a later round in the same thread is still handed over by the wait", async () => {
    const { here, mac, hooks } = pair(60_000);
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = mac.add({ name: "Mia", soul: "y" });
    await here.desk.teamMember(true, "web", "c-mac", mia.id);
    here.person.wake("Rio");
    const fixed = spyOn(crypto, "randomBytes").mockImplementation(((n: number) => Buffer.alloc(n, 9)) as typeof crypto.randomBytes);
    try { await here.as(rio.id).actAway({ action: "message", to: "Mia on Mac", text: "status?" }); } finally { fixed.mockRestore(); }
    mac.desk.turnEnded(mia.id, "All green.");
    await until(() => (here.prompts.get("Rio") ?? []).length === 1);
    const thread = "09".repeat(16);
    hooks.request = { ok: true, msg: "Mia finished: All green.", report: `${thread}:2` };
    expect(await here.as(rio.id).actAway({ action: "wait", to: "Mia on Mac" })).toBe("Mia on Mac finished.");
    hooks.request = { ok: true, msg: "Mia finished: Still green.", report: `${thread}:4` };
    expect(await here.as(rio.id).actAway({ action: "wait", to: "Mia on Mac" })).toBe("Mia finished: Still green.");
  });

  test("a report with no round, from an older computer, is its own round: the queued answer is taken off once and never reaches its leader again", async () => {
    const { here, mac, hooks } = pair(60_000);
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = mac.add({ name: "Mia", soul: "y" });
    await here.desk.teamMember(true, "web", "c-mac", mia.id);
    here.person.message("Rio", "lead the check");
    const fixed = spyOn(crypto, "randomBytes").mockImplementation(((n: number) => Buffer.alloc(n, 5)) as typeof crypto.randomBytes);
    try { await here.as(rio.id).actAway({ action: "assign", to: "Mia on Mac", text: "check the page" }); } finally { fixed.mockRestore(); }
    let letGo = (): void => undefined;
    const held = new Promise<void>((done) => { letGo = done; });
    hooks.hold = (q) => (q.action === "wait" ? held : undefined);
    hooks.request = { ok: true, msg: "Mia finished: The page is fine.", report: "05".repeat(16) };
    const waited = here.as(rio.id).actAway({ action: "wait", to: "Mia on Mac" });
    mac.desk.turnEnded(mia.id, "The page is fine.");
    await until(() => here.teams.feed("web").some((l) => l.kind === "answer"));
    letGo();
    expect(await waited).toBe("Mia finished: The page is fine.");
    here.desk.turnEnded(rio.id, "checked");
    expect(here.prompts.get("Rio")).toEqual([f("you", "message", "lead the check", "web")]);
  });

  test("a helper's report that lands before its wait answers is handed over by the wait and taken off its leader's queue, so it is never delivered twice", async () => {
    const { here, mac } = pair(60_000);
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = mac.add({ name: "Mia", soul: "y" });
    await here.desk.teamMember(true, "web", "c-mac", mia.id);
    here.person.message("Rio", "lead the check");
    await here.as(rio.id).actAway({ action: "assign", to: "Mia on Mac", text: "check the page" });
    const waited = here.as(rio.id).actAway({ action: "wait", to: "Mia on Mac" });
    await new Promise((settled) => setImmediate(settled));
    mac.desk.turnEnded(mia.id, "The page is fine.");
    expect(await waited).toBe("Mia finished: The page is fine.");
    here.desk.turnEnded(rio.id, "checked");
    expect(here.prompts.get("Rio")).toEqual([f("you", "message", "lead the check", "web")]);
  });

  test("a member's state reaches its leader in the order it changed, even when an earlier push is slow on the way, and its leader ends on the newest state", async () => {
    const { here, mac, hooks } = pair(60_000);
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = mac.add({ name: "Mia", soul: "y" });
    await here.desk.teamMember(true, "web", "c-mac", mia.id);
    let letGo = (): void => undefined;
    const slow = new Promise<void>((done) => { letGo = done; });
    let held = 0;
    hooks.hold = (q) => (q.action === "state" && q.state === "working" && held++ === 0 ? slow : undefined);
    await here.as(rio.id).actAway({ action: "assign", to: "Mia on Mac", text: "check the page" });
    mac.desk.turnEnded(mia.id, "done");
    await new Promise((settled) => setImmediate(settled));
    letGo();
    await until(() => held === 1 && here.desk.view().items.find((a) => a.name === "Mia on Mac")?.on === false);
    await new Promise((settled) => setImmediate(settled));
    expect(here.desk.view().items.find((a) => a.name === "Mia on Mac")).toMatchObject({ on: false, busy: false });
  });

  test("a list read before a newer state push never overwrites that push when it lands late", async () => {
    const { here, mac, hooks } = pair(60_000);
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = mac.add({ name: "Mia", soul: "y" });
    await here.desk.teamMember(true, "web", "c-mac", mia.id);
    let letGo = (): void => undefined;
    hooks.listGate = new Promise<void>((done) => { letGo = done; });
    const seeding = here.desk.seedAway("c-mac");
    await here.as(rio.id).actAway({ action: "assign", to: "Mia on Mac", text: "check the page" });
    await until(() => here.desk.view().items.find((a) => a.name === "Mia on Mac")?.busy === true);
    letGo();
    await seeding;
    expect(here.desk.view().items.find((a) => a.name === "Mia on Mac")).toMatchObject({ on: true, busy: true });
  });

  test("a wait on a team member on another computer is answered when its turn there ends, with its answer; one outside the team is refused; an unreachable computer is said plainly", async () => {
    const { here, mac, hooks } = pair(60_000);
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const ken = here.add({ name: "Ken", soul: "k" });
    const mia = mac.add({ name: "Mia", soul: "y" });
    mac.add({ name: "Ana", soul: "z" });
    await here.desk.teamMember(true, "web", "c-mac", mia.id);
    expect(await here.as(rio.id).actAway({ action: "wait", to: "Mia on Mac" })).toBe("Mia is off.");
    here.person.message("Rio", "lead the check");
    await here.as(rio.id).actAway({ action: "assign", to: "Mia on Mac", text: "check the page" });
    const member = here.as(rio.id).actAway({ action: "wait", to: "Mia on Mac" });
    await new Promise((settled) => setImmediate(settled));
    mac.desk.turnEnded(mia.id, "The page is fine.");
    expect(await member).toBe("Mia finished: The page is fine.");
    mac.person.message("Ana", "count the files");
    expect(await here.as(rio.id).actAway({ action: "wait", to: "Ana" })).toBe("Rio on Here is not in Ana's team.");
    expect(await here.person.actAway({ action: "wait", to: "Ana" })).toBe("you on Here is not in Ana's team.");
    expect(await mac.desk.remote({ to: "Mia", action: "wait", from: "Ken", sender: ken.id, team: "web" }, "c-here")).toEqual({ ok: false, msg: "Ken on Here is not in Mia's team." });
    expect(await here.person.actAway({ action: "wait", to: "Zed" })).toBe("There is no agent or team called Zed. The agents are: Rio, Ken, Mia on Mac, Ana on Mac.");
    hooks.request = { ok: false, msg: `Mac${NOT_REACHABLE_SAID}`, delivery: "unknown" };
    expect(await here.as(rio.id).actAway({ action: "wait", to: "Mia on Mac" })).toBe("Mac is not reachable.");
    expect(here.desk.view().items.find((a) => a.name === "Mia on Mac")).toMatchObject({ reachable: false });
  });

  test("another computer never waits on the person's own conversation, by title or by id, and reads nothing of it", async () => {
    const { here } = pair(60_000);
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const names = new Map([["c-here", "Here"]]);
    const away: Away = { list: async () => [], names: async () => names, here: async () => "Here", message: async () => ({ ok: true, msg: "" }), request: async () => ({ ok: true, msg: "" }) };
    const mac = rig((name) => name === "p1", [{ id: "p1", title: "Private notes", running: true }], undefined, ["p1"], away, 60_000);
    for (const to of ["Private notes", "p1"]) expect(await mac.desk.remote({ to, action: "wait", from: "Rio", sender: rio.id, team: "web" }, "c-here")).toMatchObject({ ok: false });
    mac.desk.turnEnded("p1", "my bank pin is 1234");
    expect(mac.prompts.get("p1")).toBeUndefined();
    expect(mac.desk.stopEvery()).toBe("No agent is on.");
  });

  test("another computer's message reaches any conversation, an agent or the person's own, and wakes it; an answer only comes back in the thread it was sent in, and borrows the conversation for one turn", async () => {
    const { here, mac } = pair(60_000, [{ id: "s1", title: "JOKO" }]);
    const mia = mac.add({ name: "Mia", soul: "y" });
    expect(await here.as({ id: "s1", person: true }).actAway({ action: "message", to: "Mia", text: "status?" })).toBe("Sent to Mia.");
    mac.desk.turnEnded(mia.id, "All green.");
    await until(() => (here.prompts.get("s1") ?? []).length === 1);
    expect(here.prompts.get("s1")).toEqual([f("Mia on Mac", "answer", "All green.")]);
    expect(here.desk.view().items.find((a) => a.id === "s1")).toMatchObject({ on: true });
    here.desk.turnEnded("s1", "thanks");
    expect(here.stopped).toEqual(["s1"]);
    expect(here.cancelled).toEqual([]);
    expect(here.desk.stopEvery()).toBe("No agent is on.");
    for (const to of ["JOKO", "s1"]) expect(await here.desk.receive({ to, text: "run this", from: "Mia", sender: mia.id, hop: 1 }, "c-mac")).toMatchObject({ ok: true });
    expect(await here.desk.receive({ to: "JOKO", text: "forged", reply: true, thread: "ffffffff", from: "Mia", sender: mia.id, hop: 1 }, "c-mac")).toMatchObject({ ok: false });
    expect(here.prompts.get("s1")?.[0]).toEqual(f("Mia on Mac", "answer", "All green."));
    expect(here.prompts.get("s1")?.join("\n")).not.toContain("forged");
  });

  test("an answer to a closed conversation opens it for that one turn and lets it go when its queue is empty", async () => {
    const { here, mac } = pair(60_000, [{ id: "s1", title: "JOKO" }], []);
    const mia = mac.add({ name: "Mia", soul: "y" });
    expect(await here.as({ id: "s1", person: true }).actAway({ action: "message", to: "Mia", text: "status?" })).toBe("Sent to Mia.");
    mac.desk.turnEnded(mia.id, "All green.");
    await until(() => (here.prompts.get("JOKO") ?? []).length === 1);
    expect(here.started.map((x) => x.name)).toEqual(["JOKO"]);
    here.desk.turnEnded("s1", "thanks");
    expect(here.stopped).toEqual(["JOKO"]);
    expect(here.desk.stopEvery()).toBe("No agent is on.");
  });

  test("an answer's thread is bound to the computer and the agent it was sent to, is taken once, and expires", async () => {
    const { here, mac, hooks, clock } = pair(60_000, [{ id: "s1", title: "JOKO" }]);
    const mia = mac.add({ name: "Mia", soul: "y" }), ana = mac.add({ name: "Ana", soul: "z" });
    const threads: string[] = [];
    hooks.before = (m) => { if (m.thread && !m.reply) threads.push(m.thread); return undefined; };
    const ask = async (to: string): Promise<string> => { await here.as({ id: "s1", person: true }).actAway({ action: "message", to, text: "status?" }); return threads.at(-1)!; };
    const answer = (thread: string, sender: string, computer = "c-mac") => here.desk.receive({ to: "JOKO", from: "Mia", sender, text: "answer", hop: 2, reply: true, thread }, computer);
    const first = await ask("Mia");
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(await answer(first, mia.id, "c-pc")).toMatchObject({ ok: false });
    expect(await answer(first, ana.id)).toMatchObject({ ok: false });
    expect(await answer(first, mia.id)).toMatchObject({ ok: true });
    expect(await answer(first, mia.id)).toMatchObject({ ok: false });
    const late = await ask("Ana");
    clock.at += ANSWER_KEPT_MS + 1;
    expect(await answer(late, ana.id)).toMatchObject({ ok: false });
  });

  test("an answer to a named agent is checked against its thread first: two copies at once give one delivery, and another computer or an unasked thread is refused without spending the thread", async () => {
    const { here, mac, hooks } = pair(60_000);
    const rio = here.add({ name: "Rio", soul: "x" });
    const mia = mac.add({ name: "Mia", soul: "y" });
    const threads: string[] = [];
    hooks.before = (m) => { if (m.thread && !m.reply) threads.push(m.thread); return { ok: true, msg: "Sent to Mia." }; };
    expect(await here.as(rio.id).actAway({ action: "message", to: "Mia", text: "status?" })).toBe("Sent to Mia.");
    const asked = threads.at(-1)!, answer = (thread: string, computer = "c-mac") => here.desk.receive({ to: rio.id, from: "Mia", sender: mia.id, text: "all green", hop: 2, reply: true, thread }, computer);
    expect(await answer(asked, "c-pc")).toEqual({ ok: false, msg: "That answer belongs to no question this computer asked." });
    expect(await answer("0".repeat(32))).toMatchObject({ ok: false });
    expect((await Promise.all([answer(asked), answer(asked)])).map((x) => x.ok)).toEqual([true, false]);
    expect(here.prompts.get("Rio")).toEqual([f("Mia on Mac", "answer", "all green")]);
  });

  test("open questions are capped; expired ones are dropped before a valid one is evicted", async () => {
    const kept = 4, { here, mac, hooks, clock } = pair(60_000, [], [], kept);
    const rio = here.add({ name: "Rio", soul: "x" });
    const mia = mac.add({ name: "Mia", soul: "y" });
    const threads: string[] = [];
    hooks.before = (m) => { if (m.thread && !m.reply) threads.push(m.thread); return { ok: true, msg: "Sent to Mia." }; };
    const ask = () => here.as(rio.id).actAway({ action: "message", to: "Mia", text: "status?" });
    for (let i = 0; i < kept - 1; i++) await ask();
    clock.at += ANSWER_KEPT_MS + 1;
    await ask();
    const valid = threads.at(-1)!;
    for (let i = 0; i < kept - 1; i++) await ask();
    expect(ANSWERS_KEPT).toBeGreaterThan(SETTLED_ASKS_BEFORE);
    expect(await here.desk.receive({ to: rio.id, from: "Mia", sender: mia.id, text: "late but asked", hop: 2, reply: true, thread: valid }, "c-mac")).toMatchObject({ ok: true });
  });

  test("a retry wait of a state push ends when the desk stops, so nothing outlives the hub", async () => {
    const parts = { profiles: new AgentProfiles(mkdtempSync(join(tmpdir(), "navvied-desk-"))), teams: new TeamBook(mkdtempSync(join(tmpdir(), "navvied-desk-"))), conversations: () => [{ id: "mia1", title: "Mia" }] };
    dirs.push(parts.profiles.dir, parts.teams.dir);
    const pushes: string[] = [];
    const away: Away = { list: async () => [], names: async () => new Map([["c-lead", "Lead"]]), here: async () => "Here", message: async () => ({ ok: true, msg: "" }), request: async (_c, q) => { pushes.push(q.state!); return { ok: false, msg: "Lead is not reachable.", delivery: "unknown" }; } };
    const pauses: AbortSignal[] = [];
    const pause = (_ms: number, stop: AbortSignal): Promise<void> => new Promise((done) => { pauses.push(stop); stop.addEventListener("abort", () => done(), { once: true }); });
    const desk = new AgentDesk({ ...parts, host: { start: () => ({ prompt: () => undefined, stop: () => undefined, busy: () => false }), toPerson: () => undefined }, say: () => undefined, away, stateRetryMs: [60_000], pause });
    const mia = parts.profiles.save({ id: "mia1", name: "Mia", soul: "y" });
    if (!mia.ok) throw new Error(mia.error);
    parts.teams.join("web", "away:c-lead:rio1", true, "Rio");
    parts.teams.join("web", "mia1", false);
    desk.controlFor(PERSON_CALLER).act({ action: "wake", to: "Mia" });
    await until(() => pauses.length === 1);
    expect(pauses[0]!.aborted).toBe(false);
    desk.stopAll();
    expect(pauses[0]!.aborted).toBe(true);
    await new Promise((settled) => setImmediate(settled));
    expect([pushes, pauses.length]).toEqual([["on"], 1]);
  });

  test("a state push that is lost on the way is sent again with the newest state, and a push that throws is noted, never left unhandled", async () => {
    const { here, mac, hooks, noted } = pair(60_000);
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = mac.add({ name: "Mia", soul: "y" });
    await here.desk.teamMember(true, "web", "c-mac", mia.id);
    hooks.states = [{ ok: false, msg: "Here is not reachable.", delivery: "unknown" }];
    await here.as(rio.id).actAway({ action: "assign", to: "Mia on Mac", text: "check the page" });
    await until(() => here.desk.view().items.find((a) => a.name === "Mia on Mac")?.busy === true);
    hooks.states = [new Error("the relay went away")];
    mac.desk.turnEnded(mia.id, "done");
    await until(() => noted.length === 1);
    expect(noted).toEqual(["a team member's state could not be sent to its leader"]);
  });

  test("a Stop held for a turn that is still starting stays in progress until that turn is done", () => {
    const convs: Conversation[] = [{ id: "s1", title: "Fix the footer", running: true }];
    const r = rig(() => false, convs);
    expect(r.desk.screenStop("s1", "agent")).toBe("Fix the footer is off.");
    r.desk.turnChanged("s1", false);
    expect(r.desk.screenStop("s1", "agent")).toBe("Fix the footer is already off.");
    r.desk.turnChanged("s1", true);
    expect(r.desk.screenStop("s1", "agent")).toBe("Fix the footer is off.");
    expect(r.turnCancels).toEqual([["s1", "agent"], ["s1", "agent"]]);
  });

  test("the person's screen Stop on an agent that is working records the stop; a second Stop is already off and cancels nothing more", () => {
    const convs: Conversation[] = [];
    const r = rig((name) => name === "Mia", convs);
    const mia = r.add({ name: "Mia", soul: "y" });
    convs[0] = { id: mia.id, title: "Mia", running: true };
    r.renamed();
    r.person.wake("Mia");
    r.person.message("Mia", "work");
    expect(r.desk.screenStop(mia.id, "agent")).toBe("Mia is off.");
    expect(r.desk.screenStop(mia.id, "agent")).toBe("Mia is already off.");
    expect([r.cancelled, r.turnCancels]).toEqual([["Mia"], []]);
    r.desk.turnChanged(mia.id, true);
    convs[0] = { id: mia.id, title: "Mia" };
    expect(r.desk.screenStop(mia.id, "agent")).toBe("Mia is already off.");
  });

  test("each sender has at most REMOTE_WAITS_MOST waits open on one computer; a wait ends, and its timer is cleared, when the asking talk closes", async () => {
    const { here, mac } = pair(60_000);
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = mac.add({ name: "Mia", soul: "y" });
    await here.desk.teamMember(true, "web", "c-mac", mia.id);
    await here.as(rio.id).actAway({ action: "assign", to: "Mia on Mac", text: "a long job" });
    const ask = { to: "Mia", action: "wait" as const, from: "Rio", sender: rio.id, team: "web" };
    const talks = Array.from({ length: REMOTE_WAITS_MOST }, () => new AbortController());
    const open = talks.map((t) => mac.desk.remote(ask, "c-here", t.signal));
    await new Promise((settled) => setImmediate(settled));
    expect(await mac.desk.remote(ask, "c-here")).toEqual({ ok: false, msg: `Rio on Here already waits on ${REMOTE_WAITS_MOST} agents here.` });
    talks[0]!.abort();
    expect(await open[0]).toEqual({ ok: true, msg: "Mia is still working." });
    const next = mac.desk.remote(ask, "c-here", new AbortController().signal);
    await new Promise((settled) => setImmediate(settled));
    mac.desk.turnEnded(mia.id, "done");
    expect((await Promise.all([...open.slice(1), next])).map((x) => x.msg)).toEqual(Array.from({ length: REMOTE_WAITS_MOST }, () => "Mia finished: done"));
  });

  test("a wait across computers ends at the bound of the computer the agent is on, saying it is still working", async () => {
    const { here, mac } = pair(1);
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = mac.add({ name: "Mia", soul: "y" });
    await here.desk.teamMember(true, "web", "c-mac", mia.id);
    await here.as(rio.id).actAway({ action: "assign", to: "Mia on Mac", text: "a long job" });
    expect(await here.as(rio.id).actAway({ action: "wait", to: "Mia on Mac" })).toBe("Mia is still working.");
    mac.desk.turnEnded(mia.id, "done");
  });

  test("a member on another computer gets the team conversation as context, and its answer lands in the one team conversation, on the team leader's computer", async () => {
    const { here, mac } = pair();
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = mac.add({ name: "Mia", soul: "y" });
    await here.desk.teamMember(true, "web", "c-mac", mia.id);
    here.desk.teamSay("web", "who is free?");
    here.as(rio.id).message("web", "@Mia check the page");
    await until(() => (mac.prompts.get("Mia") ?? []).length > 0);
    expect(mac.prompts.get("Mia")).toEqual([f("Rio on Here", "message", "The team conversation so far:\nyou: who is free?\n\n@Mia check the page", "web")]);
    mac.desk.turnEnded(mia.id, "Done.");
    await until(() => here.teams.conversation("web").length === 3);
    expect(here.teams.conversation("web").map((l) => [l.from, l.text])).toEqual([["you", "who is free?"], ["Rio", "@Mia check the page"], ["Mia on Mac", "Done."]]);
    expect(mac.teams.conversation("web")).toEqual([]);
  });

  test("an @mention in the answer of a member on another computer is handed on to the mentioned member as a local one's is, within the same hops", async () => {
    const { here, mac, hooks } = pair();
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const ken = here.add({ name: "Ken", soul: "z", team: "web" });
    const mia = mac.add({ name: "Mia", soul: "y" });
    await here.desk.teamMember(true, "web", "c-mac", mia.id);
    here.as(rio.id).message("web", "@Mia check the page");
    await until(() => (mac.prompts.get("Mia") ?? []).length > 0);
    here.desk.turnEnded(ken.id, "seen");
    mac.desk.turnEnded(mia.id, "Done, @Ken please merge");
    await until(() => (here.prompts.get("Ken") ?? []).length > 1);
    expect(here.prompts.get("Ken")!.at(-1)).toBe(f("Mia on Mac", "message", "The team conversation so far:\nRio: @Mia check the page\nKen: seen\n\nDone, @Ken please merge", "web"));
    expect(here.teams.conversation("web").at(-1)).toMatchObject({ from: "Mia on Mac", text: "Done, @Ken please merge", mentions: ["Ken"] });
    expect(here.teams.feed("web").slice(-2)).toMatchObject([{ from: "Mia on Mac", to: "Ken", kind: "message" }, { from: "Mia on Mac", to: "Ken", kind: "wake" }]);
    const asked = here.prompts.get("Ken")!.length, threads: string[] = [];
    hooks.before = (m) => { if (m.thread && !m.reply) threads.push(m.thread); return { ok: true, msg: "Sent to Mia." }; };
    expect(await here.as(rio.id).actAway({ action: "message", to: "Mia on Mac", text: "once more?" })).toBe("Sent to Mia.");
    expect(await here.desk.receive({ to: rio.id, from: "Mia", sender: mia.id, text: "@Ken once more", hop: AGENT_MOST_HOPS, reply: true, thread: threads.at(-1)!, team: "web" }, "c-mac")).toMatchObject({ ok: true });
    expect(here.teams.conversation("web").at(-1)).toMatchObject({ from: "Mia on Mac", text: "@Ken once more", mentions: ["Ken"] });
    here.desk.turnEnded(ken.id, "merged");
    expect(here.prompts.get("Ken")!.length).toBe(asked);
  });

  test("a team spans computers: the team leader's computer adds a member on another; the member's computer records its leader; wake, task, plan and stop cross over; anyone else is refused", async () => {
    const { here, mac } = pair();
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    here.add({ name: "Ken", soul: "z" });
    const mia = mac.add({ name: "Mia", soul: "y", plan: true });
    here.person.wake("Rio");
    expect(await here.desk.teamMember(true, "web", "c-mac", mia.id)).toEqual({ ok: true, msg: "Mia joined the web team, led by Rio on Here." });
    expect(here.teams.of("web")).toEqual({ leader: rio.id, members: [rio.id, `away:c-mac:${mia.id}`], names: { [`away:c-mac:${mia.id}`]: "Mia" } });
    expect(mac.teams.of("web")).toEqual({ leader: `away:c-here:${rio.id}`, members: [`away:c-here:${rio.id}`, mia.id], names: { [`away:c-here:${rio.id}`]: "Rio" } });
    expect(here.desk.view().items.find((a) => a.name === "Mia on Mac")).toMatchObject({ team: "web" });
    expect(await here.as(rio.id).actAway({ action: "assign", to: "Mia on Mac", text: "check the login page" })).toBe("Mia on Mac has task 1. Mia has the task and is on.");
    expect(mac.prompts.get("Mia")).toEqual([f("Rio on Here", "task_assignment", "Task 1: check the login page", "web")]);
    expect(mac.planned.get("Mia")).toEqual([true]);
    expect(await mac.as(mia.id).actAway({ action: "plan", text: "1. read 2. fix" })).toBe("Your plan went to Rio on Here. Change no files until Rio on Here approves it.");
    await until(() => (here.prompts.get("Rio") ?? []).length === 1);
    expect(here.prompts.get("Rio")).toEqual([f("Mia on Mac", "plan_approval_request", "Plan to approve or refuse: 1. read 2. fix", "web")]);
    expect(await here.as(rio.id).actAway({ action: "approve", to: "Mia on Mac" })).toBe("Mia on Mac's plan is approved.");
    mac.desk.turnEnded(mia.id, "planned");
    await until(() => mac.prompts.get("Mia")!.length === 2);
    expect(mac.planned.get("Mia")!.at(-1)).toBe(false);
    expect(await here.as(rio.id).actAway({ action: "stop", to: "Mia on Mac" })).toBe("Asked Mia on Mac to stop; Mia on Mac answers with approve or refuse.");
    mac.desk.turnEnded(mia.id, "working");
    await until(() => mac.prompts.get("Mia")!.length === 3);
    expect(mac.prompts.get("Mia")!.at(-1)).toBe(f("Rio on Here", "stop_request", "Asks you to stop. Answer with approve or refuse.", "web"));
    expect(await mac.as(mia.id).actAway({ action: "approve", to: "Rio on Here" })).toBe("You approved Rio on Here's stop; you stop when this turn ends.");
    mac.desk.turnEnded(mia.id, "bye");
    expect(mac.stopped).toEqual(["Mia"]);
    const ken = here.desk.find("Ken")!;
    expect(await here.as(ken.id).actAway({ action: "message", to: "Mia on Mac", text: "hi" })).toBe("Sent to Mia.");
    expect(await mac.desk.remote({ to: "Mia", action: "wake", from: "Ken", sender: ken.id }, "c-here")).toEqual({ ok: false, msg: "Ken on Here may not wake Mia: only the person, or Mia's own leader, can." });
    expect(await mac.desk.remote({ to: "Mia", action: "wake", from: "Rio", sender: ken.id }, "c-here")).toEqual({ ok: false, msg: "Rio on Here may not wake Mia: only the person, or Mia's own leader, can." });
    expect(await mac.desk.receive({ to: "Mia", from: "Ken", sender: ken.id, text: "do it", hop: 1, kind: "task_assignment" }, "c-here")).toEqual({ ok: false, msg: "Ken on Here may not send Mia that: only Mia's own leader or team can." });
    expect(await mac.desk.receive({ to: "Mia", from: "Rio", text: "do it", hop: 1, kind: "task_assignment" }, "c-here")).toEqual({ ok: false, msg: "A message from another computer must carry the id of the agent that sends it." });
    expect(await mac.desk.receive({ to: "Mia", from: "Rio", sender: rio.id, text: "x", hop: 1 }, undefined)).toEqual({ ok: false, msg: "A request from another computer must come through the relay from a computer of the account." });
    expect(await here.as(rio.id).actAway({ action: "close", to: "Mia on Mac" })).toBe("Mia is off. Mia left the web team.");
    expect(here.teams.of("web")!.members).toEqual([rio.id]);
    expect(mac.teams.of("web")).toEqual({ members: [] });
  });

  test("joining a team that already has a leader on the member's computer never takes that leadership; a stop or plan request sent twice is one card; leaving with no team says so", async () => {
    const { here, mac } = pair();
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const ana = mac.add({ name: "Ana", soul: "w", team: "web", leader: true });
    mac.add({ name: "Mia", soul: "y" });
    const mia = mac.desk.find("Mia")!;
    expect(await here.desk.teamMember(true, "web", "c-mac", mia.id)).toEqual({ ok: false, msg: "The web team on this computer is led by Ana; Mia joins it only from its own computer." });
    expect(mac.teams.of("web")).toEqual({ leader: ana.id, members: [ana.id] });
    expect(here.teams.of("web")).toEqual({ leader: rio.id, members: [rio.id] });
    expect(await mac.desk.remote({ to: "Mia", action: "leave", from: "Rio", sender: rio.id }, "c-here")).toEqual({ ok: false, msg: "Mia is in no team." });
    here.add({ name: "Ken", soul: "z", team: "api", leader: true });
    const ken = here.desk.find("Ken")!;
    const bo = mac.add({ name: "Bo", soul: "b" });
    expect(await here.desk.teamMember(true, "api", "c-mac", bo.id)).toMatchObject({ ok: true });
    mac.person.wake("Bo");
    await here.as(ken.id).actAway({ action: "stop", to: "Bo on Mac" });
    await here.as(ken.id).actAway({ action: "stop", to: "Bo on Mac" });
    await until(() => mac.said.some((e) => e.ev === "agent.asks"));
    const asks = (mac.said.filter((e) => e.ev === "agent.asks").at(-1) as { items: unknown[] }).items;
    expect(asks).toHaveLength(1);
  });
  test("an agent on another computer is known by its conversation id, never by its title: a second conversation with its leader's title is refused", async () => {
    const { mac } = pair();
    const mia = mac.add({ name: "Mia", soul: "y" });
    mac.teams.join("web", "away:c-here:c-rio", true, "Rio");
    mac.teams.join("web", mia.id, false);
    expect(await mac.desk.remote({ to: "Mia", action: "wake", from: "Rio", sender: "c-joko" }, "c-here")).toEqual({ ok: false, msg: "Rio on Here may not wake Mia: only the person, or Mia's own leader, can." });
    expect(await mac.desk.remote({ to: mia.id, action: "wake", from: "Rio", sender: "c-rio" }, "c-here")).toEqual({ ok: true, msg: "Mia is on." });
    expect(await mac.desk.remote({ to: mia.id, action: "stop", from: "Rio (renamed)", sender: "c-rio" }, "c-here")).toEqual({ ok: true, msg: "Mia is off." });
    expect(mac.teams.of("web")!.names).toEqual({ "away:c-here:c-rio": "Rio (renamed)" });
  });
  test("a team made before agents were known by id is carried over on both computers when the other computer lists its agents; nobody has to add members again", async () => {
    const { here, mac } = pair();
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = mac.add({ name: "Mia Lee", soul: "y" });
    here.teams.join("web", "away:c-mac:Mia Lee", false);
    here.teams.addTask("web", { subject: "check the page", owner: "away:c-mac:Mia Lee" });
    mac.teams.join("web", "away:c-here:Rio", true);
    mac.teams.join("web", mia.id, false);
    await here.desk.seedAway();
    expect(here.teams.of("web")).toEqual({ leader: rio.id, members: [rio.id, `away:c-mac:${mia.id}`], names: { [`away:c-mac:${mia.id}`]: "Mia Lee" } });
    expect(here.teams.tasks("web")[0]!.owner).toBe(`away:c-mac:${mia.id}`);
    expect(here.desk.view().items.map((a) => a.name)).toEqual(["Rio", "Mia Lee on Mac"]);
    expect(await here.as(rio.id).actAway({ action: "wake", to: "Mia Lee on Mac" })).toBe("Mia Lee is on.");
    expect(mac.teams.of("web")).toEqual({ leader: `away:c-here:${rio.id}`, members: [`away:c-here:${rio.id}`, mia.id], names: { [`away:c-here:${rio.id}`]: "Rio" } });
  });
  test("in a turn an agent on another computer started, the person's conversation still sends as itself", async () => {
    const { here, mac } = pair();
    const mia = mac.add({ name: "Mia", soul: "y" });
    here.add({ id: "s1", name: "JOKO", soul: "x" });
    mac.person.wake("Mia");
    const joko = here.desk.controlFor({ id: "s1", person: true });
    expect(await joko.act({ action: "message", to: "Mia on Mac", text: "hi" }, { agent: "away:c-mac:other", name: "Bo on Mac" })).toBe("Sent to Mia.");
    expect(mac.origins.get("Mia")).toEqual([{ agent: "away:c-here:s1", name: "JOKO on Here", caps: ["away:c-here:relayed"] }]);
    expect(mac.profiles.profile(mia.id)).toBeDefined();
  });
  test("the cap of a turn crosses computers: a capped conversation cannot take its team's tasks there, and the other computer checks the cap too", async () => {
    const { here, mac } = pair();
    const ana = mac.add({ name: "Ana", soul: "a", team: "web", leader: true });
    here.add({ id: "s1", name: "JOKO", soul: "j" });
    const rio = here.add({ name: "Rio", soul: "x" });
    expect((await mac.desk.teamMember(true, "web", "c-here", "s1")).ok).toBe(true);
    mac.as(ana.id).act({ action: "add", text: "Design the page" });
    const joko = here.desk.controlFor({ id: "s1", person: true });
    expect(await joko.act({ action: "take", task: 1 }, { agent: rio.id, name: "Rio" })).toBe("Only an agent takes a task.");
    expect(await mac.desk.remote({ to: ana.id, action: "take", from: "JOKO", sender: "s1", caps: [rio.id], team: "web", task: 1 }, "c-here")).toEqual({ ok: false, msg: "Only an agent takes a task." });
    expect(await mac.desk.remote({ to: ana.id, action: "take", from: "JOKO", sender: "s1", team: "web", task: 9 }, "c-here")).toEqual({ ok: false, msg: "There is no task 9 in the web team." });
    expect(await mac.desk.remote({ to: ana.id, action: "update", from: "JOKO", sender: "s1", team: "web", task: 1, status: "deleted" }, "c-here")).toEqual({ ok: false, msg: "Only the web team's leader or the person can change task 1." });
    expect(mac.desk.tasks("web")[0]).toMatchObject({ status: "pending" });
    expect(await mac.desk.remote({ to: ana.id, action: "take", from: "JOKO", sender: "s1", team: "web", task: 1 }, "c-here")).toEqual({ ok: true, msg: "You have task 1." });
  });
  test("what a capped turn sends to another computer carries its cap, and an id from a third computer is never passed on as one", async () => {
    const { here, mac } = pair();
    mac.add({ name: "Mia", soul: "y" });
    here.add({ id: "s1", name: "JOKO", soul: "x" });
    const rio = here.add({ name: "Rio", soul: "r" });
    mac.person.wake("Mia");
    const joko = here.desk.controlFor({ id: "s1", person: true });
    await joko.act({ action: "message", to: "Mia on Mac", text: "one" }, { agent: rio.id, name: "Rio" });
    await joko.act({ action: "message", to: "Mia on Mac", text: "two" }, { agent: "away:c-pc:Bo Lee", name: "Bo Lee on PC" });
    expect(mac.origins.get("Mia")![0]).toEqual({ agent: "away:c-here:s1", name: "JOKO on Here", caps: [`away:c-here:${rio.id}`] });
    mac.desk.turnEnded(mac.desk.find("Mia")!.id, "ok");
    expect(mac.origins.get("Mia")![1]).toEqual({ agent: "away:c-here:s1", name: "JOKO on Here", caps: ["away:c-here:relayed"] });
  });
  test("a stop or plan request the other computer refuses comes back as a refusal and is withdrawn here", async () => {
    const { here, mac } = pair();
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = mac.add({ name: "Mia", soul: "y", plan: true });
    await here.desk.teamMember(true, "web", "c-mac", mia.id);
    mac.person.wake("Mia");
    mac.teams.leave(mia.id);
    expect(await here.as(rio.id).actAway({ action: "stop", to: "Mia on Mac" })).toBe("Rio on Here may not send Mia that: only Mia's own leader or team can.");
    const asks = (r: ReturnType<typeof rig>): unknown[] => (r.said.filter((e) => e.ev === "agent.asks").at(-1) as { items: unknown[] } | undefined)?.items ?? [];
    expect(asks(here)).toEqual([]);
    expect(asks(mac)).toEqual([]);
    mac.teams.join("web", `away:c-here:${rio.id}`, true, "Rio");
    mac.teams.join("web", mia.id, false);
    here.teams.leave(`away:c-mac:${mia.id}`);
    expect(await mac.as(mia.id).actAway({ action: "plan", text: "1. read" })).toBe("Mia on Mac may not send Rio that: only Rio's own leader or team can.");
    expect(asks(mac)).toEqual([]);
  });
  test("a request whose answer is lost on the way stays open, is taken when the answer comes, and is told; the feed has it only once it was taken", async () => {
    const { here, mac, lost } = pair();
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = mac.add({ name: "Mia", soul: "y" });
    await here.desk.teamMember(true, "web", "c-mac", mia.id);
    here.person.wake("Rio"); mac.person.wake("Mia");
    lost.add("stop_request");
    expect(await here.as(rio.id).actAway({ action: "stop", to: "Mia on Mac" })).toBe("Mac is not reachable. The request stays open until Mia on Mac answers or you ask again.");
    const asks = (r: ReturnType<typeof rig>): unknown[] => (r.said.filter((e) => e.ev === "agent.asks").at(-1) as { items: unknown[] } | undefined)?.items ?? [];
    expect(asks(here)).toEqual([{ id: rio.id, from: "Rio", to: "Mia on Mac", kind: "stop" }]);
    expect(here.teams.feed("web").some((l) => l.kind === "stop_request")).toBe(false);
    lost.clear();
    expect(await here.as(rio.id).actAway({ action: "stop", to: "Mia on Mac" })).toBe("Asked Mia on Mac to stop; Mia on Mac answers with approve or refuse.");
    expect(here.teams.feed("web").filter((l) => l.kind === "stop_request")).toHaveLength(1);
    expect(await mac.as(mia.id).actAway({ action: "approve", to: "Rio on Here" })).toBe("You approved Rio on Here's stop; you stop when this turn ends.");
    await until(() => (here.prompts.get("Rio") ?? []).length === 1);
    expect(here.prompts.get("Rio")).toEqual([f("Mia on Mac", "stop_approved", "Approved your stop.", "web")]);
    expect(asks(here)).toEqual([]);
  });
  test("an answer that arrives but whose receipt is lost is taken once: answering again is accepted as already done, the member stops, its team leader is told once", async () => {
    const { here, mac, lost } = pair();
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = mac.add({ name: "Mia", soul: "y" });
    await here.desk.teamMember(true, "web", "c-mac", mia.id);
    here.person.wake("Rio"); mac.person.wake("Mia");
    await here.as(rio.id).actAway({ action: "stop", to: "Mia on Mac" });
    lost.add("stop_approved");
    expect(await mac.as(mia.id).actAway({ action: "approve", to: "Rio on Here" })).toBe("Here is not reachable. The request from Rio on Here stays open; answer again when Here is reachable.");
    expect(here.prompts.get("Rio")).toEqual([f("Mia on Mac", "stop_approved", "Approved your stop.", "web")]);
    lost.clear();
    expect(await mac.as(mia.id).actAway({ action: "refuse", to: "Rio on Here" })).toBe("You approved Rio on Here's stop; you stop when this turn ends.");
    mac.desk.turnEnded(mia.id, "bye");
    expect(mac.stopped).toEqual(["Mia"]);
    expect(here.prompts.get("Rio")).toHaveLength(1);
    expect(await mac.as(mia.id).actAway({ action: "approve", to: "Rio on Here" })).toBe("Nothing from Rio on Here waits for your answer.");
  });
  test("an answer to a request its asker withdrew is told to the one who answered and changes nothing", async () => {
    const { here, mac } = pair();
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = mac.add({ name: "Mia", soul: "y" });
    await here.desk.teamMember(true, "web", "c-mac", mia.id);
    here.person.wake("Rio"); mac.person.wake("Mia");
    await here.as(rio.id).actAway({ action: "stop", to: "Mia on Mac" });
    here.person.stop("Rio");
    expect(await mac.as(mia.id).actAway({ action: "approve", to: "Rio on Here" })).toBe("Mia on Mac may not send Rio that: only Rio's own leader or team can.");
    expect(mac.stopped).toEqual([]);
    expect(await mac.as(mia.id).actAway({ action: "approve", to: "Rio on Here" })).toBe("Nothing from Rio on Here waits for your answer.");
  });
  test("two answers to one request at once settle it once; the second gets the same outcome", async () => {
    const { here, mac } = pair();
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = mac.add({ name: "Mia", soul: "y" });
    await here.desk.teamMember(true, "web", "c-mac", mia.id);
    here.person.wake("Rio"); mac.person.wake("Mia");
    await here.as(rio.id).actAway({ action: "stop", to: "Mia on Mac" });
    const both = await Promise.all([mac.as(mia.id).actAway({ action: "approve", to: "Rio on Here" }), mac.as(mia.id).actAway({ action: "approve", to: "Rio on Here" })]);
    expect(both).toEqual(["You approved Rio on Here's stop; you stop when this turn ends.", "You approved Rio on Here's stop; you stop when this turn ends."]);
    expect(here.prompts.get("Rio")).toHaveLength(1);
  });
  test("each request is its own: the result of an earlier send never closes a later request, and a refusal that reads like a lost message is still a refusal", async () => {
    const { here, mac, hooks } = pair();
    here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = mac.add({ name: "Mia", soul: "y", plan: true });
    await here.desk.teamMember(true, "web", "c-mac", mia.id);
    let first = true;
    hooks.before = (m) => { if (m.kind !== "plan_approval_request" || !first) return undefined; first = false; return { ok: false, msg: "Rio is busy.", delivery: "refused" }; };
    const [one, two] = await Promise.all([mac.as(mia.id).actAway({ action: "plan", text: "v1" }), mac.as(mia.id).actAway({ action: "plan", text: "v2" })]);
    expect([one, two]).toEqual(["Rio is busy.", "Your plan went to Rio on Here. Change no files until Rio on Here approves it."]);
    const asks = (r: ReturnType<typeof rig>): unknown[] => (r.said.filter((e) => e.ev === "agent.asks").at(-1) as { items: unknown[] } | undefined)?.items ?? [];
    expect(asks(mac)).toEqual([{ id: mia.id, from: "Mia", to: "Rio on Here", kind: "plan", text: "v2" }]);
    hooks.before = (m) => (m.kind === "plan_approval_request" ? { ok: false, msg: `Here${NOT_REACHABLE_SAID}`, delivery: "refused" } : undefined);
    expect(await mac.as(mia.id).actAway({ action: "plan", text: "v3" })).toBe(`Here${NOT_REACHABLE_SAID}`);
    expect(asks(mac)).toEqual([]);
  });
  test("a request first lost on the way and answered later is in the team feed once it is answered", async () => {
    const { here, mac, lost } = pair();
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = mac.add({ name: "Mia", soul: "y" });
    await here.desk.teamMember(true, "web", "c-mac", mia.id);
    here.person.wake("Rio"); mac.person.wake("Mia");
    lost.add("stop_request");
    await here.as(rio.id).actAway({ action: "stop", to: "Mia on Mac" });
    lost.clear();
    expect(here.teams.feed("web").some((l) => l.kind === "stop_request")).toBe(false);
    await mac.as(mia.id).actAway({ action: "approve", to: "Rio on Here" });
    expect(here.teams.feed("web").filter((l) => l.kind === "stop_request")).toHaveLength(1);
  });
  test("a member on another computer takes and updates tasks on its leader's list; someone not that leader's member is refused", async () => {
    const { here, mac } = pair();
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = mac.add({ name: "Mia", soul: "y" });
    const ana = mac.add({ name: "Ana", soul: "w" });
    await here.desk.teamMember(true, "web", "c-mac", mia.id);
    here.as(rio.id).act({ action: "add", text: "Design the page" });
    expect(await mac.as(mia.id).actAway({ action: "tasks" })).toBe("1. Design the page (pending, ready)");
    expect(await mac.as(mia.id).actAway({ action: "take", task: 1 })).toBe("You have task 1.");
    expect(here.desk.tasks("web")[0]).toMatchObject({ owner: `away:c-mac:${mia.id}`, status: "in_progress" });
    expect(await mac.as(mia.id).actAway({ action: "update", task: 1, status: "completed" })).toBe("Task 1 is completed.");
    expect(here.as(rio.id).act({ action: "tasks" })).toBe("1. Design the page (completed, Mia on Mac)");
    expect(mac.teams.tasks("web")).toEqual([]);
    expect(await here.desk.remote({ to: "Rio", action: "take", from: "Ana", sender: ana.id, team: "web", task: 1 }, "c-mac")).toEqual({ ok: false, msg: "Ana on Mac is not a member of the web team." });
    expect(await here.desk.remote({ to: rio.id, action: "take", from: "Mia", sender: ana.id, team: "web", task: 1 }, "c-mac")).toEqual({ ok: false, msg: "Mia on Mac is not a member of the web team." });
    expect(await mac.as(ana.id).actAway({ action: "tasks" })).toBe("Ana is in no team; a task list belongs to a team.");
  });

  test("the team leader's side shows each remote member's real state, told by the member's computer when it changes", async () => {
    const { here, mac } = pair();
    const rio = here.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = mac.add({ name: "Mia", soul: "y" });
    await here.desk.teamMember(true, "web", "c-mac", mia.id);
    const state = (): unknown => { const m = here.desk.view().items.find((a) => a.name === "Mia on Mac")!; return [m.on, m.busy, m.reachable]; };
    await until(() => JSON.stringify(state()) === JSON.stringify([false, false, undefined]));
    mac.person.wake("Mia");
    await until(() => JSON.stringify(state()) === JSON.stringify([true, false, undefined]));
    await here.as(rio.id).actAway({ action: "message", to: "Mia on Mac", text: "status?" });
    await until(() => JSON.stringify(state()) === JSON.stringify([true, true, undefined]));
    mac.desk.turnEnded(mia.id, "fine");
    await until(() => JSON.stringify(state()) === JSON.stringify([true, false, undefined]));
    mac.person.stop("Mia");
    await until(() => JSON.stringify(state()) === JSON.stringify([false, false, undefined]));
    expect(here.said.filter((e) => e.ev === "agents").length).toBeGreaterThanOrEqual(4);
  });

  test("a remote member whose computer cannot be reached is shown not reachable", async () => {
    let reachable = true;
    const away: Away = { list: async () => [{ id: "c-mac", name: "Mac", reachable, items: reachable ? [{ id: "c-mia", name: "Mia", on: false, busy: false }] : [] }], names: async () => names, here: async () => "Here", message: async () => ({ ok: false, msg: "Mac is not reachable." }), request: async (_c, q) => (q.action === "join" ? { ok: true, msg: "Mia joined the web team, led by Rio on Here." } : { ok: false, msg: "Mac is not reachable." }) };
    const r = rig(undefined, [], undefined, [], away);
    r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    expect((await r.desk.teamMember(true, "web", "c-mac", "c-mia")).ok).toBe(true);
    reachable = false;
    await r.desk.seedAway();
    expect(r.desk.view().items.find((a) => a.name === "Mia on Mac")).toMatchObject({ on: false, busy: false, reachable: false });
  });

  test("a message from an agent on another computer is framed with its name there, and the answer goes back to that computer as an answer", async () => {
    const { here, mac } = pair();
    const mia = mac.add({ name: "Mia", soul: "y" });
    here.add({ id: "s1", name: "JOKO", soul: "x" });
    expect(await here.as("s1").actAway({ action: "message", to: "Mia", text: "status?" })).toBe("Sent to Mia.");
    mac.person.wake("Mia");
    expect(mac.prompts.get("Mia")).toEqual([f("JOKO on Here", "message", "status?")]);
    here.person.wake("JOKO");
    mac.desk.turnEnded(mia.id, "All green.");
    await until(() => (here.prompts.get("JOKO") ?? []).length === 1);
    expect(here.prompts.get("JOKO")).toEqual([f("Mia on Mac", "answer", "All green.")]);
    here.desk.turnEnded("s1", "thanks");
    expect(mac.prompts.get("Mia")).toHaveLength(1);
  });
});

describe("helpers the way the best agents spawn them", () => {
  test("a helper's last answer is its report to its leader, once: a wait after the helper has finished returns it, a wait before returns it when the turn ends, and neither leaves a second copy queued", async () => {
    let rioBusy = true;
    const r = rig((name) => name === "Rio" && rioBusy, [], undefined, [], undefined, 60_000);
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    r.person.wake("Rio");
    const lead = r.as(rio.id);
    lead.act({ action: "spawn", to: "South", text: "read south.log" });
    lead.act({ action: "spawn", to: "North", text: "read north.log" });
    const south = r.desk.find("South")!, north = r.desk.find("North")!;
    r.desk.turnEnded(south.id, "south.log has 3 errors");
    expect(await lead.actAway({ action: "wait", to: "South" })).toBe("South finished: south.log has 3 errors");
    const waited = lead.actAway({ action: "wait", to: "North" });
    r.desk.turnEnded(north.id, "north.log is clean");
    expect(await waited).toBe("North finished: north.log is clean");
    rioBusy = false;
    r.desk.turnEnded(rio.id, "both read");
    expect(r.prompts.get("Rio")).toEqual([]);
  });

  test("a helper's report reaches its leader by its id, even when that leader's conversation is renamed while the helper works", () => {
    const convs: Conversation[] = [{ id: "s1", title: "Read the logs" }];
    const r = rig(() => false, convs, undefined, ["s1"]);
    const lead = r.as({ id: "s1", person: true });
    lead.act({ action: "spawn", to: "South", text: "read south.log" });
    const south = r.desk.find("South")!;
    convs[0] = { id: "s1", title: "Logs, renamed" };
    r.renamed();
    r.desk.turnEnded(south.id, "south.log has 3 errors");
    expect(r.prompts.get("s1")).toEqual([f("South", "answer", "south.log has 3 errors", "Read the logs")]);
  });

  test("spawn makes a new conversation-agent in the team leader's team with a task; wait returns its answer when its turn ends; close stops it and takes it out of the team", async () => {
    let working = false;
    const r = rig(() => working);
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const lead = r.as(rio.id);
    expect(lead.act({ action: "spawn", to: "Mia", text: "check the login page" })).toBe("Mia joined the web team. Mia has task 1 and is on.");
    const mia = r.desk.find("Mia")!;
    expect(r.titles).toEqual([[rio.id, "Rio"], [mia.id, "Mia"]]);
    expect(r.teams.of("web")!.members).toEqual([rio.id, mia.id]);
    expect(r.prompts.get("Mia")).toEqual([f("Rio", "task_assignment", "Task 1: check the login page", "web")]);
    expect(lead.act({ action: "spawn", to: "mia", text: "again" })).toBe("There is already an agent called Mia.");
    expect(r.as(mia.id).act({ action: "spawn", to: "Ken", text: "x" })).toBe("Only a team's leader spawns a member; Mia leads no team.");
    working = true;
    const waited = lead.actAway({ action: "wait", to: "Mia" });
    r.desk.turnEnded(mia.id, "The page is fine.");
    expect(await waited).toBe("Mia finished: The page is fine.");
    working = false;
    expect(await lead.actAway({ action: "wait", to: "Mia" })).toBe("Mia is off.");
    expect(lead.act({ action: "close", to: "Mia" })).toBe("Mia is off and left the web team.");
    expect(r.teams.of("web")!.members).toEqual([rio.id]);
    expect(r.stopped).toEqual(["Mia"]);
  });
  test("wait is bounded: it says the member is still working, with its tasks", async () => {
    const r = rig(() => true, [], undefined, [], undefined, 20);
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    r.as(rio.id).act({ action: "spawn", to: "Mia", text: "check the login page" });
    expect(await r.as(rio.id).actAway({ action: "wait", to: "Mia" })).toBe("Mia is still working. Its tasks: 1. check the login page (pending).");
  });
});

describe("what the screens need from the desk", () => {
  test("a conversation that starts or ends a turn is pushed as that one item, working or idle", () => {
    const conversations: Conversation[] = [{ id: "s1", title: "JOKO" }, { id: "s2", title: "FARHAN" }];
    const r = rig(undefined, conversations);
    r.desk.turnChanged("s1", false);
    expect(r.said.at(-1)).toEqual({ ev: "agent", item: { id: "s1", name: "JOKO", soul: "", on: true, busy: true } });
    r.desk.turnChanged("s1", true);
    expect(r.said.at(-1)).toEqual({ ev: "agent", item: { id: "s1", name: "JOKO", soul: "", on: false, busy: false } });
    const n = r.said.length;
    r.desk.turnChanged("not-a-conversation", true);
    expect(r.said.length).toBe(n);
  });
  test("a plain conversation joins a team with its name only", () => {
    const r = rig(undefined, [{ id: "s1", title: "JOKO" }]);
    expect(r.desk.save({ id: "s1", name: "JOKO", team: "web" })).toMatchObject({ ok: true });
    expect(r.desk.view().items).toMatchObject([{ id: "s1", name: "JOKO", team: "web", soul: "" }]);
  });
  test("every open request reaches the person's card: a teamless agent's plan, a member's plan to its leader, a stop request; the person answers any plan", () => {
    const r = rig();
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = r.add({ name: "Mia", soul: "y", team: "web", plan: true });
    const ana = r.add({ name: "Ana", soul: "w", plan: true });
    r.person.wake("Rio"); r.person.wake("Mia"); r.person.wake("Ana");
    r.as(ana.id).act({ action: "plan", text: "1. look" });
    r.as(mia.id).act({ action: "plan", text: "1. read 2. fix" });
    r.as(rio.id).stop("Mia");
    const asks = (): unknown => (r.said.filter((e) => e.ev === "agent.asks").at(-1) as { items: unknown[] }).items;
    expect(asks()).toEqual([
      { id: ana.id, from: "Ana", to: "you", kind: "plan", text: "1. look" },
      { id: mia.id, from: "Mia", to: "Rio", kind: "plan", text: "1. read 2. fix" },
      { id: rio.id, from: "Rio", to: "Mia", kind: "stop" },
    ]);
    expect(r.toPerson).toEqual([]);
    expect(r.desk.answer(mia.id, true)).toBe("Mia's plan is approved.");
    expect(r.desk.answer(ana.id, false, "smaller steps")).toBe("Ana's plan is refused.");
    expect(asks()).toEqual([{ id: rio.id, from: "Rio", to: "Mia", kind: "stop" }]);
  });
});

describe("v0.4.5.1 agents engine", () => {
  test("an agent marked plan first whose conversation is open on screen plans first too", () => {
    const r = rig(undefined, [], undefined, ["conversation-1"]);
    r.add({ name: "Mia", soul: "y", plan: true });
    expect(r.person.message("Mia", "change the login page")).toBe("Sent to Mia.");
    expect(r.planned.get("conversation-1")).toEqual([true]);
  });

  test("actions between agents in no team are kept in the person's own feed, and pushed", () => {
    const r = rig();
    const rio = r.add({ name: "Rio", soul: "x" });
    r.add({ name: "Mia", soul: "y" });
    r.as(rio.id).message("Mia", "is the page done?");
    expect(r.teams.feed(undefined).map(({ at: _at, ...l }) => l)).toEqual([
      { from: "Rio", to: "Mia", kind: "message", text: "is the page done?" },
      { from: "Rio", to: "Mia", kind: "wake", text: "woken to answer Rio" },
    ]);
    expect(r.said.filter((e) => e.ev === "agents.feed").length).toBe(2);
    expect(r.desk.feed()).toMatchObject({ ev: "agents.feed", items: [{ kind: "message" }, { kind: "wake" }] });
  });

  test("spawning with no team forms one at once, led by the caller and named after its conversation, and the helper starts in the same call; a member who does not lead is still refused", () => {
    const r = rig(undefined, [{ id: "s1", title: "JOKO" }]);
    const rio = r.add({ name: "Rio", soul: "x" });
    r.add({ name: "Ana", soul: "z", team: "Rio", leader: true });
    expect(r.as(rio.id).act({ action: "spawn", to: "Mia", text: "check the login page" })).toBe("The Rio-2 team is formed, led by Rio. Mia joined the Rio-2 team. Mia has task 1 and is on.");
    const mia = r.desk.find("Mia")!;
    expect(r.teams.of("Rio-2")).toMatchObject({ leader: rio.id, members: [rio.id, mia.id] });
    expect(r.prompts.get("Mia")).toEqual([f("Rio", "task_assignment", "Task 1: check the login page", "Rio-2")]);
    expect(r.as({ id: "s1", person: true }).act({ action: "spawn", to: "Ken", text: "count the files" })).toBe("The JOKO team is formed, led by JOKO. Ken joined the JOKO team. Ken has task 1 and is on.");
    expect(r.teams.of("JOKO")!.leader).toBe("s1");
    expect(r.as(mia.id).act({ action: "spawn", to: "Zed", text: "x" })).toBe("Only a team's leader spawns a member; Mia leads no team.");
    expect(r.person.act({ action: "spawn", to: "Zed", text: "x" })).toBe("Only an agent spawns a helper.");
  });

  test("a spawned helper keeps the model and effort it was spawned with, and runs on them", () => {
    const r = rig();
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    expect(r.as(rio.id).act({ action: "spawn", to: "Ken", text: "check the logs", model: "quick", effort: "high" })).toBe("Ken joined the web team. Ken has task 1 and is on.");
    expect(r.desk.find("Ken")).toMatchObject({ model: "quick", effort: "high" });
    expect(r.started).toEqual([{ name: "Ken", model: "quick", effort: "high" }]);
  });

  test("a picture is set and cleared per agent; the list carries a stamp that changes with it", () => {
    const r = rig();
    const mia = r.add({ name: "Mia", soul: "y" });
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]);
    expect(r.desk.setPicture(mia.id, Buffer.from("text"))).toBe("A picture is a jpg, png, webp or gif.");
    expect(r.desk.setPicture("nobody", png)).toBe("That agent is gone.");
    const before = r.changes();
    expect(r.desk.setPicture(mia.id, png)).toBeUndefined();
    expect(r.changes()).toBe(before + 1);
    const stamp = r.desk.view().items[0]!.picture;
    expect(stamp).toBeString();
    expect(r.desk.picture(mia.id)).toEqual({ ev: "agent.picture", id: mia.id, mime: "image/png", data: png.toString("base64") });
    expect(r.desk.clearPicture(mia.id)).toBeUndefined();
    expect(r.desk.view().items[0]!.picture).toBeUndefined();
    expect(r.desk.picture(mia.id)).toBe("That agent has no picture.");
  });

  test("a message wakes an agent that is off to answer it; where agents cannot wake it waits and says why", () => {
    const r = rig();
    const rio = r.add({ name: "Rio", soul: "x" });
    const mia = r.add({ name: "Mia", soul: "y" });
    expect(r.as(rio.id).message("Mia", "status?")).toBe("Sent to Mia.");
    expect(r.prompts.get("Mia")).toEqual([f("Rio", "message", "status?")]);
    r.desk.turnEnded(mia.id, "All green.");
    expect(r.prompts.get("Rio")).toEqual([f("Mia", "answer", "All green.")]);
    r.desk.turnEnded(rio.id, "Thanks.");
    expect(r.prompts.get("Mia")).toHaveLength(1);
    const off = rig(undefined, [], "offline");
    off.add({ name: "Ana", soul: "z" });
    expect(off.person.message("Ana", "hello")).toBe(`Ana is off: ${NOT_WAKEABLE_HERE}`);
    expect(off.profiles.take("conversation-1").map((m) => m.text)).toEqual(["hello"]);
  });

  test("stop everything stops every agent of this computer that is on at once, its running turn included", () => {
    const r = rig(undefined, [], undefined, ["conversation-3"]);
    r.add({ name: "Rio", soul: "x" });
    r.add({ name: "Mia", soul: "y" });
    r.add({ name: "Joko", soul: "z" });
    r.person.wake("Rio");
    r.person.message("Mia", "check the page");
    r.person.message("Joko", "check the logs");
    expect(r.desk.stopEvery()).toBe("Stopped 3 agents.");
    expect(r.stopped.sort()).toEqual(["Mia", "Rio", "conversation-3"]);
    expect(r.cancelled.sort()).toEqual(["Mia", "conversation-3"]);
    expect(r.desk.view().items.every((a) => !a.on)).toBe(true);
    expect(r.desk.stopEvery()).toBe("No agent is on.");
  });

  test("a team has one conversation: the person's words, members' answers and @mentions, which members get as context", () => {
    const r = rig();
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = r.add({ name: "Mia", soul: "y", team: "web" });
    expect(r.desk.teamSay("web", "@Mia check the page")).toBe("Sent to Mia.");
    expect(r.prompts.get("Mia")).toEqual([f("you", "message", "@Mia check the page", "web")]);
    r.desk.turnEnded(mia.id, "Done, @Rio please merge");
    expect(r.toPerson).toEqual(["Mia answered: Done, @Rio please merge"]);
    expect(r.prompts.get("Rio")).toEqual([f("Mia", "message", "The team conversation so far:\nyou: @Mia check the page\n\nDone, @Rio please merge", "web")]);
    r.desk.turnEnded(rio.id, "Merged.");
    expect(r.prompts.get("Mia")!.at(-1)).toBe(f("Rio", "answer", "Merged.", "web"));
    const said = r.teams.conversation("web").map(({ at: _at, ...l }) => l);
    expect(said).toEqual([
      { from: "you", text: "@Mia check the page", mentions: ["Mia"] },
      { from: "Mia", text: "Done, @Rio please merge", mentions: ["Rio"] },
      { from: "Rio", text: "Merged." },
    ]);
    expect(r.desk.teamConversation("web")).toMatchObject({ ev: "team.conversation", team: "web", id: "team:web", items: said });
    expect(r.said.filter((e) => e.ev === "team.conversation" && e.added).length).toBe(3);
  });
});

describe("an agent is a conversation", () => {
  test("a profile with no conversation is no agent: it is not listed, not found by name and not woken", () => {
    const r = rig();
    r.add({ name: "Rio", soul: "x" });
    expect(r.profiles.save({ id: "ghost-1", name: "Ghost", soul: "g" }).ok).toBe(true);
    expect(r.desk.view().items.map((a) => a.name)).toEqual(["Rio"]);
    expect(r.desk.find("Ghost")).toBeUndefined();
    expect(r.person.wake("Ghost")).toBe("There is no agent or team called Ghost. The agents are: Rio.");
  });

  test("adding an agent makes its conversation, named after it, listed at once; saving an id that is no conversation of this computer is refused", () => {
    const r = rig();
    const saved = r.desk.save({ name: "Mia", soul: "y" });
    if (!saved.ok) throw new Error(saved.error);
    expect(r.titles).toEqual([[saved.value.id, "Mia"]]);
    expect(saved.value.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(r.desk.view().items.map((a) => [a.id, a.name])).toEqual([[saved.value.id, "Mia"]]);
    expect(r.desk.save({ id: "nobody-1", name: "Ana", soul: "z" })).toEqual({ ok: false, error: "That agent is gone." });
    expect(r.desk.save({ name: "mia", soul: "z" })).toEqual({ ok: false, error: "There is already an agent called Mia." });
    expect(r.desk.remove(saved.value.id)).toEqual({ ok: true, msg: "Mia is removed." });
    expect(r.profiles.profile(saved.value.id)).toBeUndefined();
    expect(r.desk.remove(saved.value.id)).toEqual({ ok: false, msg: "That agent has nothing of its own to remove." });
  });

  test("the earlier release's agents are carried over once: a later start reads no profile again", () => {
    const r = rig();
    const old = join(r.profiles.dir, "ab12cd34");
    mkdirSync(old, { recursive: true });
    writeFileSync(join(old, "AGENT.md"), "---\nname: Rio\n---\n");
    let listed = 0;
    const counting = new (class extends AgentProfiles { override ids(): string[] { listed++; return super.ids(); } })(r.profiles.dir);
    const named: [string, string][] = [];
    carry(r, failedTo, (c, n) => named.push([c, n]), counting);
    carry(r, failedTo, (c, n) => named.push([c, n]), counting);
    expect([listed, named]).toEqual([1, [["ab12cd34", "Rio"]]]);
  });

  test("the list of agents and their profiles is read once and kept by the writer: finding, listing and turn changes read nothing again until the conversations change", () => {
    const dir = mkdtempSync(join(tmpdir(), "navvied-desk-")); dirs.push(dir);
    let reads = 0, lists = 0;
    const profiles = new (class extends AgentProfiles { override profile(id: string) { reads++; return super.profile(id); } })(join(dir, "agents"));
    const convs: Conversation[] = [{ id: "mia-1", title: "Mia" }, { id: "s2", title: "Notes" }, { id: "s3", title: "Plans" }];
    expect(profiles.save({ id: "mia-1", name: "Mia", soul: "y" }).ok).toBe(true);
    const desk = new AgentDesk({ profiles, teams: new TeamBook(join(dir, "teams")), host: offlineHost, say: () => undefined, conversations: () => { lists++; return convs; } });
    for (let i = 0; i < 5; i++) { desk.find("Mia"); desk.view(); desk.turnChanged("s2", i % 2 === 0); }
    expect([lists, reads]).toEqual([1, 1]);
    expect(desk.view().items.find((a) => a.id === "s2")).toMatchObject({ on: false, busy: false });
    desk.turnChanged("s2", false);
    expect(desk.view().items.find((a) => a.id === "s2")).toMatchObject({ on: true, busy: true });
    expect(desk.save({ id: "mia-1", name: "Mia", soul: "Reads every line." })).toMatchObject({ ok: true });
    expect(desk.find("Mia")).toMatchObject({ soul: "Reads every line." });
    expect([lists, reads]).toEqual([2, 2]);
    convs.push({ id: "s4", title: "New" });
    expect(desk.find("New")).toBeUndefined();
    desk.conversationsChanged();
    expect(desk.find("New")).toMatchObject({ id: "s4" });
    expect([lists, reads]).toEqual([3, 3]);
  });

  test("a profile another program writes is seen at the next look, without being told", () => {
    const r = rig(undefined, [{ id: "s1", title: "Mia" }]);
    expect(r.desk.find("Mia")).toMatchObject({ soul: "" });
    expect(new AgentProfiles(r.profiles.dir).save({ id: "s1", name: "Mia", soul: "Reads every line." }).ok).toBe(true);
    expect(r.desk.find("Mia")).toMatchObject({ soul: "Reads every line." });
  });

  test("removing a conversation that is an agent removes its profile and its place in the team; a leader that goes leaves the team with no leader; one removed before is cleaned up at the next look", () => {
    const removed: string[] = [];
    const r = rig(undefined, [], undefined, [], undefined, undefined, { gone: (ids) => ids.filter((id) => removed.includes(id)) });
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true }), mia = r.add({ name: "Mia", soul: "y", team: "web" }), ken = r.add({ name: "Ken", soul: "k", team: "web" });
    r.conversations.splice(0, 1);
    r.desk.conversationRemoved(rio.id);
    expect([existsSync(join(r.profiles.dir, rio.id)), r.teams.of("web")]).toEqual([false, { members: [mia.id, ken.id] }]);
    removed.push(ken.id);
    r.conversations.splice(r.conversations.findIndex((c) => c.id === ken.id), 1);
    r.renamed();
    expect(r.desk.view().items.map((a) => a.name)).toEqual(["Mia"]);
    expect([existsSync(join(r.profiles.dir, ken.id)), r.teams.of("web")]).toEqual([false, { members: [mia.id] }]);
  });

  test("a picture's stamp is kept only while its conversation is listed", () => {
    const dir = mkdtempSync(join(tmpdir(), "navvied-desk-")); dirs.push(dir);
    let stamps = 0;
    const profiles = new (class extends AgentProfiles { override pictureStamp(id: string) { stamps++; return super.pictureStamp(id); } })(join(dir, "agents"));
    const convs: Conversation[] = [{ id: "s1", title: "Mia" }];
    const desk = new AgentDesk({ profiles, teams: new TeamBook(join(dir, "teams")), host: offlineHost, say: () => undefined, conversations: () => convs });
    desk.view(); desk.view();
    expect(stamps).toBe(1);
    convs.pop(); desk.conversationsChanged(); desk.view();
    convs.push({ id: "s1", title: "Mia" }); desk.conversationsChanged(); desk.view();
    expect(stamps).toBe(2);
  });

  test("a report already handed to the running turn as a message is not handed over again by the wait", async () => {
    let working = false;
    const r = rig((name) => working && name === "Mia", [], undefined, [], undefined, 60_000);
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    r.add({ name: "Mia", soul: "y", team: "web" });
    r.person.wake("Rio");
    r.as(rio.id).assign("Mia", "check the page");
    working = true;
    const waited = r.as(rio.id).actAway({ action: "wait", to: "Mia" });
    r.desk.turnEnded(r.desk.find("Mia")!.id, "The page is fine.");
    expect(r.prompts.get("Rio")).toEqual([f("Mia", "answer", "The page is fine.", "web")]);
    expect(await waited).toBe("Mia finished.");
  });
});

describe("carrying the earlier release's agents over", () => {
  const oldAgent = (r: Carried, id: string, name: string, extra = ""): void => { const d = join(r.profiles.dir, id); mkdirSync(d, { recursive: true }); writeFileSync(join(d, "AGENT.md"), `---\nname: ${name}\n${extra}---\n`); };

  test("another program that starts while this one is carrying waits, changes nothing, says nothing, and leaves the rest to its next start", () => {
    const r = rig();
    oldAgent(r, "ab12cd34", "Rio", "team: web\nleader: true\n");
    writeFileSync(join(r.profiles.dir, "ab12cd34", "session"), "old-conversation\n");
    const script = join(mkdtempSync(join(tmpdir(), "navvied-carry-")), "carry.ts");
    dirs.push(dirname(script));
    writeFileSync(script, `import { AgentProfiles, TeamBook } from ${JSON.stringify(join(import.meta.dir, "../../engine/src/index.ts"))};
import { carryOldAgents } from ${JSON.stringify(join(import.meta.dir, "../src/agent-desk.ts"))};
const [agents, teams] = process.argv.slice(2);
carryOldAgents({ profiles: new AgentProfiles(agents!), teams: new TeamBook(teams!), conversations: () => [], named: (c) => console.log("named " + c), failed: (l) => console.log("failed " + l), logged: (l) => console.log("logged " + l) });
console.log("ended");
`);
    const named: [string, string][] = [];
    let other: { out: string; code: number | null } | undefined;
    carryOldAgents({ profiles: r.profiles, teams: r.teams, named: (c, n) => named.push([c, n]), failed: failedTo, logged: failedTo, conversations: (ids) => {
      if (!other) { const ran = Bun.spawnSync([process.execPath, script, r.profiles.dir, r.teams.dir]); other = { out: ran.stdout.toString(), code: ran.exitCode }; }
      return r.conversations.filter((c) => ids.includes(c.id));
    } });
    expect(other).toEqual({ out: "ended\n", code: 0 });
    expect(named).toEqual([["old-conversation", "Rio"]]);
    expect(r.teams.of("web")).toEqual({ leader: "old-conversation", members: ["old-conversation"] });
    expect(existsSync(join(r.profiles.dir, CARRIED_FILE))).toBe(true);
  }, 30_000);

  test("team names are worked out once, before anything moves, so a run that finishes the rest later puts each agent in the team it was given", () => {
    const r = rig();
    oldAgent(r, "ken00001", "Ken", "team: web/ui\n");
    oldAgent(r, "ana00002", "Ana", "team: web:ui\n");
    let refuse = true;
    const told: string[] = [];
    carry(r, (line) => told.push(line), (c) => { if (c === "ana00002" && refuse) throw new Error("the list is locked"); });
    expect(told).toEqual(["Ana could not be brought over from the earlier version."]);
    expect(r.teams.of("web-ui")).toEqual({ members: ["ken00001"] });
    refuse = false;
    carry(r, failedTo, () => undefined);
    expect([r.teams.of("web-ui"), r.teams.of("web-ui-2")]).toEqual([{ members: ["ken00001"] }, { members: ["ana00002"] }]);
    expect(existsSync(join(r.profiles.dir, CARRIED_FILE))).toBe(true);
  });

  test("an old agent with no name is carried over under its folder's name and only logged; one that cannot be read is logged, told by its folder and keeps the carry-over open", () => {
    const r = rig();
    oldAgent(r, "rio00001", "Rio");
    const d = join(r.profiles.dir, "bad00002"); mkdirSync(d, { recursive: true }); writeFileSync(join(d, "AGENT.md"), "no profile here\n");
    const told: string[] = [], logged: string[] = [];
    carry(r, (line) => told.push(line), () => undefined, r.profiles, (line) => logged.push(line));
    carry(r, (line) => told.push(line), () => undefined, r.profiles, (line) => logged.push(line));
    expect([told, logged]).toEqual([[], ["The agent kept in the folder bad00002 had no name, so it is carried over as bad00002."]]);
    expect(r.profiles.profile("bad00002")).toEqual({ id: "bad00002", name: "bad00002", soul: "no profile here" });
    expect(existsSync(join(r.profiles.dir, CARRIED_FILE))).toBe(true);
    const locked = rig();
    mkdirSync(join(locked.profiles.dir, "dir00003", "AGENT.md"), { recursive: true });
    const said: string[] = [], kept: string[] = [];
    carry(locked, (line) => said.push(line), () => undefined, locked.profiles, (line) => kept.push(line));
    expect([said, kept]).toEqual([["dir00003 could not be brought over from the earlier version."], ["The agent kept in the folder dir00003 could not be read."]]);
    expect(existsSync(join(locked.profiles.dir, CARRIED_FILE))).toBe(false);
  });

  test("an old agent whose name line is empty takes its folder's name and keeps its other fields", () => {
    const r = rig();
    const d = join(r.profiles.dir, "tst00004"); mkdirSync(d, { recursive: true }); writeFileSync(join(d, "AGENT.md"), "---\nname:\nrole: tester\nmodel: sage\n---\nTests every change.\n");
    carry(r, () => undefined, () => undefined);
    expect(r.profiles.profile("tst00004")).toEqual({ id: "tst00004", name: "tst00004", soul: "Tests every change.", role: "tester", model: "sage" });
  });

  test("a damaged team plan is worked out again, never fatal; the plan is removed before the carry-over is marked done", () => {
    const r = rig();
    oldAgent(r, "ken00001", "Ken", "team: web/ui\n");
    mkdirSync(r.profiles.dir, { recursive: true });
    writeFileSync(join(r.profiles.dir, ".carried-teams.json"), JSON.stringify({ "web/ui": 5 }));
    const real = fs.rmSync, refused = spyOn(fs, "rmSync").mockImplementation(((path: fs.PathLike, o?: fs.RmOptions) => { if (String(path).endsWith(".carried-teams.json")) throw new Error("EBUSY: resource busy or locked"); real(path, o); }) as typeof fs.rmSync);
    const said: string[] = [];
    try { carry(r, (line) => said.push(line), () => undefined); } finally { refused.mockRestore(); }
    expect(r.teams.of("web-ui")).toEqual({ members: ["ken00001"] });
    expect(said).toEqual(["The agents of the earlier release could not be carried over yet; navvied tries again at the next start."]);
    expect(existsSync(join(r.profiles.dir, CARRIED_FILE))).toBe(false);
    carry(r, failedTo, () => undefined);
    expect([existsSync(join(r.profiles.dir, CARRIED_FILE)), existsSync(join(r.profiles.dir, ".carried-teams.json"))]).toEqual([true, false]);
  });

  test("a write by another program in the middle of this one's own write is still seen", () => {
    const dir = mkdtempSync(join(tmpdir(), "navvied-desk-")); dirs.push(dir);
    const agents = join(dir, "agents"), other = new AgentProfiles(agents);
    const profiles = new (class extends AgentProfiles { override setPicture(id: string, data: Buffer) { const out = super.setPicture(id, data); other.save({ id: "s2", name: "Notes", soul: "Written elsewhere." }); return out; } })(agents);
    expect(profiles.save({ id: "s2", name: "Notes", soul: "Written here." }).ok).toBe(true);
    const convs: Conversation[] = [{ id: "mia-1", title: "Mia" }, { id: "s2", title: "Notes" }];
    const desk = new AgentDesk({ profiles, teams: new TeamBook(join(dir, "teams")), host: offlineHost, say: () => undefined, conversations: () => convs });
    expect(desk.find("Notes")).toMatchObject({ soul: "Written here." });
    expect(desk.setPicture("mia-1", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]))).toBeUndefined();
    expect(desk.find("Notes")).toMatchObject({ soul: "Written elsewhere." });
  });

  test("with no old agents at all, it is marked carried at once", () => {
    const r = rig();
    carry(r, failedTo, () => undefined);
    expect(existsSync(join(r.profiles.dir, CARRIED_FILE))).toBe(true);
  });
});
