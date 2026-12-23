import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentBook, MOST_HOPS, type NamedAgent } from "@navvied/engine";
import { AgentDesk, NOT_WAKEABLE_HERE, PERSON, offlineHost, type RunningAgent } from "../src/agent-desk.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
afterAll(hook("agent desk removes what it made", async () => { await removeTrees(dirs); }), HOOK_MS);

function rig(busy = (_name: string): boolean => false) {
  const dir = mkdtempSync(join(tmpdir(), "navvied-desk-")); dirs.push(dir);
  const book = new AgentBook(dir);
  const add = (a: Omit<NamedAgent, "id">): NamedAgent => { const r = book.save(a); if (!r.ok) throw new Error(r.error); return r.value; };
  const prompts = new Map<string, string[]>();
  const stopped: string[] = [];
  const toPerson: string[] = [];
  let changes = 0;
  const desk = new AgentDesk(book, {
    start: (agent): RunningAgent => { prompts.set(agent.name, prompts.get(agent.name) ?? []); return { prompt: (text) => prompts.get(agent.name)!.push(text), stop: () => stopped.push(agent.name), busy: () => busy(agent.name) }; },
    toPerson: (text) => toPerson.push(text),
  }, () => { changes++; });
  return { book, add, desk, prompts, stopped, toPerson, changes: () => changes };
}

describe("agents on and off", () => {
  test("waking starts one conversation for the agent and hands it what waited; stopping ends it; every change is told", () => {
    const r = rig();
    const rio = r.add({ name: "Rio", soul: "Leads the web team.", team: "web", leader: true });
    r.add({ name: "Mia", soul: "Reviews pages.", team: "web" });
    const person = r.desk.controlFor(PERSON);
    expect(person.message("Mia", "check the login page")).toBe("Mia is off: the message waits until Mia is woken.");
    expect(person.wake("Mia")).toBe("Mia is on.");
    expect(person.wake("Mia")).toBe("Mia is already on.");
    expect(r.prompts.get("Mia")).toEqual(["Message from you: check the login page"]);
    expect(r.desk.controlFor(rio.id).stop("Mia")).toBe("Mia is off.");
    expect(r.stopped).toEqual(["Mia"]);
    expect(r.changes()).toBeGreaterThanOrEqual(2);
    expect(r.desk.view().items.map((a) => [a.name, a.on])).toEqual([["Mia", false], ["Rio", false]]);
  });
  test("a team message reaches every member, on or off; an unknown name is said with the names there are", () => {
    const r = rig();
    r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    r.add({ name: "Mia", soul: "y", team: "web" });
    const person = r.desk.controlFor(PERSON);
    person.wake("Rio");
    expect(person.message("web", "deploy at 5")).toBe("Sent to the web team: Mia, Rio.");
    expect(r.prompts.get("Rio")).toEqual(["Message from you to the web team: deploy at 5"]);
    person.wake("Mia");
    expect(r.prompts.get("Mia")).toEqual(["Message from you to the web team: deploy at 5"]);
    expect(person.message("Zed", "hi")).toBe("There is no agent or team called Zed. The agents are: Mia, Rio.");
  });
});

describe("rights", () => {
  test("a leader controls its own team only, a member controls nobody, the person everyone", () => {
    const r = rig();
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = r.add({ name: "Mia", soul: "y", team: "web" });
    r.add({ name: "Ken", soul: "z", team: "api" });
    expect(r.desk.controlFor(rio.id).assign("Ken", "x")).toBe("Rio may not assign Ken: only the person, or Ken's own leader, can.");
    expect(r.desk.controlFor(mia.id).wake("Rio")).toBe("Mia may not wake Rio: only the person, or Rio's own leader, can.");
    expect(r.desk.controlFor(rio.id).assign("Mia", "review the login page")).toBe("Mia has the task and is on.");
    expect(r.prompts.get("Mia")).toEqual(["Task from Rio: review the login page"]);
    expect(r.desk.controlFor(PERSON).stop("Rio")).toBe("Rio is already off.");
  });
});

describe("answers", () => {
  test("the answer to a message goes back to who sent it, once; to the person it is shown in the main conversation", () => {
    const r = rig();
    const rio = r.add({ name: "Rio", soul: "x", team: "web", leader: true });
    const mia = r.add({ name: "Mia", soul: "y", team: "web" });
    const person = r.desk.controlFor(PERSON);
    person.wake("Rio"); person.wake("Mia");
    r.desk.controlFor(rio.id).message("Mia", "is the page done?");
    r.desk.turnEnded(mia.id, "Yes, merged.");
    expect(r.prompts.get("Rio")).toEqual(["Answer from Mia: Yes, merged."]);
    r.desk.turnEnded(rio.id, "Thanks.");
    expect(r.prompts.get("Mia")).toEqual(["Message from Rio: is the page done?"]);
    person.message("Rio", "status?");
    r.desk.turnEnded(rio.id, "All green.");
    expect(r.toPerson).toEqual(["Rio answered: All green."]);
  });
  test("silent sends nothing back; forward passes the answer on; a thread stops at the most hops", () => {
    const r = rig();
    const a = r.add({ name: "Ana", soul: "x", reply: { forward: "Bo" } });
    const b = r.add({ name: "Bo", soul: "y", reply: { forward: "Ana" } });
    const s = r.add({ name: "Sil", soul: "z", reply: "silent" });
    const person = r.desk.controlFor(PERSON);
    for (const n of ["Ana", "Bo", "Sil"]) person.wake(n);
    person.message("Sil", "do it");
    r.desk.turnEnded(s.id, "done");
    expect(r.toPerson).toEqual([]);
    person.message("Ana", "start");
    for (let i = 0; i < MOST_HOPS + 3; i++) r.desk.turnEnded(i % 2 === 0 ? a.id : b.id, `round ${i}`);
    const passed = (r.prompts.get("Ana")!.length - 1) + r.prompts.get("Bo")!.length;
    expect(passed).toBe(MOST_HOPS - 1);
  });
});

describe("a busy agent", () => {
  test("keeps messages in order and takes the next only when its turn ends, so each answer goes to the right sender", () => {
    let working = true;
    const r = rig(() => working);
    const mia = r.add({ name: "Mia", soul: "y" });
    const ken = r.add({ name: "Ken", soul: "z" });
    const rio = r.add({ name: "Rio", soul: "x" });
    const person = r.desk.controlFor(PERSON);
    for (const n of ["Mia", "Ken", "Rio"]) person.wake(n);
    r.desk.controlFor(ken.id).message("Mia", "first");
    r.desk.controlFor(rio.id).message("Mia", "second");
    expect(r.prompts.get("Mia")).toEqual([]);
    working = false;
    r.desk.turnEnded(mia.id, "the person's own turn");
    expect(r.prompts.get("Mia")).toEqual(["Message from Ken: first"]);
    r.desk.turnEnded(mia.id, "answer one");
    expect(r.prompts.get("Ken")).toEqual(["Answer from Mia: answer one"]);
    expect(r.prompts.get("Mia")).toEqual(["Message from Ken: first", "Message from Rio: second"]);
    r.desk.turnEnded(mia.id, "answer two");
    expect(r.prompts.get("Rio")).toEqual(["Answer from Mia: answer two"]);
  });
});

describe("where agents cannot wake", () => {
  test("a message or a task still waits in the inbox, and waking says why it cannot", () => {
    const dir = mkdtempSync(join(tmpdir(), "navvied-desk-")); dirs.push(dir);
    const book = new AgentBook(dir);
    const mia = book.save({ name: "Mia", soul: "y" });
    if (!mia.ok) throw new Error(mia.error);
    const person = new AgentDesk(book, offlineHost, () => undefined).controlFor(PERSON);
    expect(person.wake("Mia")).toBe(NOT_WAKEABLE_HERE);
    expect(person.message("Mia", "hello")).toBe("Mia is off: the message waits until Mia is woken.");
    expect(person.assign("Mia", "review the README")).toBe(`Mia has the task. ${NOT_WAKEABLE_HERE}`);
    expect(book.take(mia.value.id).map((m) => [m.text, m.task ?? false])).toEqual([["hello", false], ["review the README", true]]);
  });
});

