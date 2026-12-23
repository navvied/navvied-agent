import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentBook, MOST_HOPS, agentRights, answerFor, type AgentMessage } from "../src/named-agents.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
const book = (): AgentBook => { const d = mkdtempSync(join(tmpdir(), "navvied-agents-")); dirs.push(d); return new AgentBook(d); };
afterAll(hook("named agents removes what it made", async () => { await removeTrees(dirs); }), HOOK_MS);

const saved = (b: AgentBook, fields: Parameters<AgentBook["save"]>[0]) => { const r = b.save(fields); if (!r.ok) throw new Error(r.error); return r.value; };

describe("an agent is a file the person can read", () => {
  test("saved through the book it is AGENT.md with its fields on top and its soul below; editing the file changes the agent", () => {
    const b = book();
    const rio = saved(b, { name: "Rio", soul: "Careful reviewer. Reads every line.", team: "web", leader: true, folder: "/work/shop", reply: "answer" });
    const file = join(b.dir, rio.id, "AGENT.md");
    expect(readFileSync(file, "utf8")).toBe("---\nname: Rio\nteam: web\nleader: true\nfolder: /work/shop\nreply: answer\n---\n\nCareful reviewer. Reads every line.\n");
    writeFileSync(file, readFileSync(file, "utf8").replace("Careful reviewer.", "Fast reviewer.").replace("reply: answer", "reply: forward:Mia"));
    expect(b.list()).toEqual([{ id: rio.id, name: "Rio", soul: "Fast reviewer. Reads every line.", team: "web", leader: true, folder: "/work/shop", reply: { forward: "Mia" } }]);
  });
  test("a name is needed, is unique whatever its case, and a soul is needed", () => {
    const b = book();
    saved(b, { name: "Rio", soul: "x" });
    expect(b.save({ name: "rio", soul: "y" })).toEqual({ ok: false, error: "There is already an agent called Rio." });
    expect(b.save({ name: " ", soul: "y" })).toMatchObject({ ok: false });
    expect(b.save({ name: "Mia", soul: "" })).toMatchObject({ ok: false });
  });
  test("a team has a name and a leader among its members; removing an agent takes it out of the list", () => {
    const b = book();
    const rio = saved(b, { name: "Rio", soul: "x", team: "web", leader: true });
    saved(b, { name: "Mia", soul: "y", team: "web" });
    expect(b.teams()).toEqual([{ name: "web", leader: "Rio", members: ["Mia", "Rio"] }]);
    expect(b.remove(rio.id)).toBe(true);
    expect(b.list().map((a) => a.name)).toEqual(["Mia"]);
    expect(b.teams()).toEqual([{ name: "web", members: ["Mia"] }]);
  });
});

describe("who may control whom", () => {
  test("the person controls everyone; a leader its own members; nobody else anyone", () => {
    const b = book();
    const rio = saved(b, { name: "Rio", soul: "x", team: "web", leader: true });
    const mia = saved(b, { name: "Mia", soul: "y", team: "web" });
    const ken = saved(b, { name: "Ken", soul: "z", team: "api", leader: true });
    for (const action of ["wake", "stop", "assign"] as const) {
      expect(agentRights("person", action, mia)).toBe(true);
      expect(agentRights(rio, action, mia)).toBe(true);
      expect(agentRights(ken, action, mia)).toBe(false);
      expect(agentRights(mia, action, rio)).toBe(false);
    }
    expect(agentRights(mia, "message", ken)).toBe(true);
    expect(agentRights(rio, "stop", rio)).toBe(true);
  });
});

describe("answers between agents", () => {
  const message = (over: Partial<AgentMessage> = {}): AgentMessage => ({ from: "Rio", to: "Mia", text: "check the login page", thread: "t1", hop: 1, reply: false, ...over });
  test("an answer goes back to the sender once; a reply never starts another; silent sends nothing; forward passes it on", () => {
    expect(answerFor(message(), "answer", "done, two bugs")).toEqual({ from: "Mia", to: "Rio", text: "done, two bugs", thread: "t1", hop: 2, reply: true });
    expect(answerFor(message({ reply: true }), "answer", "thanks")).toBeUndefined();
    expect(answerFor(message(), "silent", "done")).toBeUndefined();
    expect(answerFor(message(), { forward: "Ken" }, "done")).toEqual({ from: "Mia", to: "Ken", text: "done", thread: "t1", hop: 2, reply: false });
  });
  test("a thread stops at the most hops, so two agents never talk in a loop", () => {
    expect(answerFor(message({ hop: MOST_HOPS }), { forward: "Rio" }, "again")).toBeUndefined();
    expect(answerFor(message({ hop: MOST_HOPS - 1 }), { forward: "Rio" }, "again")?.hop).toBe(MOST_HOPS);
  });
});

describe("messages to an agent that is off", () => {
  test("wait in its inbox, in order, and are handed over once when it wakes", () => {
    const b = book();
    const mia = saved(b, { name: "Mia", soul: "y" });
    b.post(mia.id, { from: "Rio", to: "Mia", text: "one", thread: "t1", hop: 1, reply: false });
    b.post(mia.id, { from: "Ken", to: "Mia", text: "two", thread: "t2", hop: 1, reply: false });
    expect(b.take(mia.id).map((m) => m.text)).toEqual(["one", "two"]);
    expect(b.take(mia.id)).toEqual([]);
  });
});
