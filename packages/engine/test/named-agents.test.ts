import { AGENT_MOST_HOPS } from "@navvied/protocol";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { lockedChange } from "../src/state-file.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentProfiles, agentRights, answerFor, type AgentMessage } from "../src/named-agents.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
const book = (): AgentProfiles => { const d = mkdtempSync(join(tmpdir(), "navvied-agents-")); dirs.push(d); return new AgentProfiles(d); };
afterAll(hook("named agents removes what it made", async () => { await removeTrees(dirs); }), HOOK_MS);

let next = 0;
type Fields = Omit<Parameters<AgentProfiles["save"]>[0], "id">;
const withId = (fields: Fields) => ({ id: `conversation-${++next}`, ...fields });
const saved = (b: AgentProfiles, fields: Fields) => { const r = b.save(withId(fields)); if (!r.ok) throw new Error(r.error); return r.value; };

describe("an agent is a file the person can read", () => {
  test("saved through the book it is AGENT.md with its profile on top and its soul below; editing the file changes the agent", () => {
    const b = book();
    const rio = saved(b, { name: "Rio", soul: "Careful reviewer. Reads every line.", role: "reviewer", skills: ["release-notes", "Bad Name", "release-notes", "review"], model: "sage", effort: "low", folder: "/work/shop", reply: "answer", plan: true });
    const file = join(b.dir, rio.id, "AGENT.md");
    expect(readFileSync(file, "utf8")).toBe("---\nname: Rio\nrole: reviewer\nmodel: sage\neffort: low\nfolder: /work/shop\nskills: release-notes, review\nreply: answer\nplan: true\n---\n\nCareful reviewer. Reads every line.\n");
    writeFileSync(file, readFileSync(file, "utf8").replace("Careful reviewer.", "Fast reviewer.").replace("reply: answer", "reply: forward:Mia").replace("effort: low", "effort: loud"));
    expect(b.profile(rio.id)).toEqual({ id: rio.id, name: "Rio", soul: "Fast reviewer. Reads every line.", role: "reviewer", skills: ["release-notes", "review"], model: "sage", folder: "/work/shop", reply: { forward: "Mia" }, plan: true });
  });
  test("a picture is a file beside the profile: an image of at most 256 KB, checked by its bytes; cleared, it is gone", () => {
    const b = book();
    const rio = saved(b, { name: "Rio", soul: "x" });
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    expect(b.pictureStamp(rio.id)).toBeUndefined();
    expect(b.setPicture(rio.id, Buffer.from("not a picture"))).toBe("A picture is a jpg, png, webp or gif.");
    expect(b.setPicture(rio.id, Buffer.concat([png, Buffer.alloc(256 * 1024)]))).toBe("A picture is at most 256 KB.");
    expect(b.setPicture("../x", png)).toBe("An agent is a conversation: it needs the conversation's id.");
    expect(b.picture(rio.id)).toBeUndefined();
    expect(b.setPicture(rio.id, png)).toBeUndefined();
    expect(b.picture(rio.id)).toEqual({ mime: "image/png", data: png });
    expect(b.pictureStamp(rio.id)).toMatch(/.+-b$/);
    expect(b.profile(rio.id)).not.toHaveProperty("picture");
    b.clearPicture(rio.id);
    expect(b.picture(rio.id)).toBeUndefined();
    expect(b.pictureStamp(rio.id)).toBeUndefined();
  });
  test("a team is never kept in the profile: team.json is its one place", () => {
    const b = book();
    const rio = saved(b, { name: "Rio", soul: "x" });
    writeFileSync(join(b.dir, rio.id, "AGENT.md"), "---\nname: Rio\nteam: web\nleader: true\n---\n\nx\n");
    expect(b.profile(rio.id)).toEqual({ id: rio.id, name: "Rio", soul: "x" });
  });
  test("a name is needed; a soul is optional, so any conversation can join a team; a profile is kept only under a conversation's id", () => {
    const b = book();
    expect(b.save(withId({ name: " ", soul: "y" }))).toMatchObject({ ok: false });
    const mia = saved(b, { name: "Mia", soul: "" });
    expect(readFileSync(join(b.dir, mia.id, "AGENT.md"), "utf8")).toBe("---\nname: Mia\n---\n");
    expect(b.profile(mia.id)).toEqual({ id: mia.id, name: "Mia", soul: "" });
    expect(b.save({ id: "../x", name: "Ana", soul: "y" })).toEqual({ ok: false, error: "An agent is a conversation: it needs the conversation's id." });
  });
  test("a save takes the folder's lock before it writes: when the lock cannot be had nothing is written, so a save is never said to fail after it landed", () => {
    const b = book();
    mkdirSync(b.dir, { recursive: true });
    lockedChange(join(b.dir, ".version"), () => { expect(() => b.save(withId({ name: "Rio", soul: "x" }))).toThrow(); });
    expect(b.ids()).toEqual([]);
    expect(b.version()).toBe(0);
  });

  test("removing a profile leaves only the others; a conversation's folder with no profile is not one", () => {
    const b = book();
    const rio = saved(b, { name: "Rio", soul: "x" }), mia = saved(b, { name: "Mia", soul: "y" });
    b.post("conversation-memory-only", { from: "you", to: "x", text: "t", thread: "t", hop: 1, reply: false });
    expect(b.remove(rio.id)).toBe(true);
    expect(b.ids()).toEqual([mia.id]);
  });
});

describe("who may control whom", () => {
  test("the person controls everyone; a leader its own members; nobody else anyone", () => {
    const rio = { id: "a", name: "Rio", soul: "x", team: "web", leader: true }, mia = { id: "b", name: "Mia", soul: "y", team: "web" }, ken = { id: "c", name: "Ken", soul: "z", team: "api", leader: true };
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
    expect(answerFor(message({ hop: AGENT_MOST_HOPS }), { forward: "Rio" }, "again")).toBeUndefined();
    expect(answerFor(message({ hop: AGENT_MOST_HOPS - 1 }), { forward: "Rio" }, "again")?.hop).toBe(AGENT_MOST_HOPS);
  });
});

describe("messages to an agent that is off", () => {
  test("wait in its inbox, in order, and are handed over once when it wakes", () => {
    const b = book();
    const mia = saved(b, { name: "Mia", soul: "y" });
    b.post(mia.id, { from: "Rio", to: "Mia", text: "one", thread: "t1", hop: 1, reply: false });
    b.post(mia.id, { from: "Ken", to: "Mia", text: "two", thread: "t2", hop: 1, reply: false });
    expect(b.hold(mia.id).map((m) => m.text)).toEqual(["one", "two"]);
  });

  test("stay in the inbox until they are answered, belong to the program that took them while it runs, and go on when it is gone", () => {
    const b = book();
    const mia = saved(b, { name: "Mia", soul: "y" });
    b.post(mia.id, { from: "Rio", to: "Mia", text: "one", thread: "t1", hop: 1, reply: false }, { from: "Ken", to: "Mia", text: "two", thread: "t2", hop: 1, reply: false });
    expect(b.resumes(mia.id)).toBe(false);
    const [one, two] = b.hold(mia.id), parent = { pid: process.ppid, start: "" }, gone = { pid: process.pid, start: "another start" };
    expect(b.resumes(mia.id)).toBe(true);
    b.settle(mia.id, new Map([[one!.key!, { ...one!, held: parent }], [two!.key!, { ...two!, held: parent }]]));
    expect(b.resumes(mia.id)).toBe(false);
    expect(b.hold(mia.id)).toEqual([]);
    b.settle(mia.id, new Map([[one!.key!, undefined], [two!.key!, { ...two!, held: gone }]]));
    expect(b.resumes(mia.id)).toBe(true);
    expect(b.hold(mia.id).map((m) => m.text)).toEqual(["two"]);
    b.settle(mia.id, new Map([[two!.key!, undefined]]));
    expect(b.inbox(mia.id)).toEqual([]);
  });
});
