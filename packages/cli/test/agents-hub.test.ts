import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { EngineEvent } from "@navvied/protocol";
import { agentMessage } from "@navvied/engine";
import { configPath } from "../src/config.ts";
import { createHub } from "../src/commands/hub.ts";
import { endHub, fakeIO, remove, startMockModel, tempDir, until } from "./helpers.ts";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(() => { mock.stop(); dirs.forEach(remove); });

type Ev = EngineEvent & { [k: string]: any };
const framed = (from: string, kind: string, body: string, team?: string): string => JSON.stringify(agentMessage({ from, kind, ...(team ? { team } : {}) }, body)).slice(1, -1);

function open(extra: object = {}, config: object = { models: {} }, prepare: (agentsDir: string) => void = () => undefined) {
  const state = tempDir(), work = tempDir();
  dirs.push(state, work);
  const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" };
  mkdirSync(dirname(configPath(env)), { recursive: true });
  writeFileSync(configPath(env), JSON.stringify(config), { mode: 0o600 });
  prepare(join(dirname(configPath(env)), "agents"));
  const fake = fakeIO({ env });
  const hub = createHub({ json: false, yes: false, thinking: false, cwd: work, ...extra } as never, fake.io, { watch: false });
  const got: Ev[] = [];
  hub.attach({ owner: true, send: (line) => { got.push(JSON.parse(String(line))); } }, 0);
  const send = (cmd: object): void => { hub.command(JSON.stringify(cmd), (line) => { got.push(JSON.parse(line)); }); };
  const last = (ev: string): Ev | undefined => [...got].reverse().find((e) => e.ev === ev);
  return { env, work, hub, got, send, last, err: fake.err, agentsDir: join(dirname(configPath(env)), "agents") };
}

const told = (body: { messages: { content: unknown }[] }): string => body.messages.map((m) => String(m.content)).join("\n\n");

describe("named agents in the hub", () => {
  test("an agent saved from a page is a file, wakes into its own conversation with its soul, answers a message back to the person, and stops", async () => {
    const h = open();
    h.send({ cmd: "agent.save", name: "Rio", soul: "You are Rio, a careful reviewer.", team: "web", leader: true, folder: h.work });
    await until(() => h.last("agents")?.items?.length === 1);
    const rio = h.last("agents")!.items[0];
    expect(rio).toMatchObject({ name: "Rio", team: "web", leader: true, on: false });
    expect(readFileSync(join(h.agentsDir, rio.id, "AGENT.md"), "utf8")).toContain("You are Rio, a careful reviewer.");
    const before = mock.requests.length;
    h.send({ cmd: "agent.wake", id: rio.id });
    await until(() => h.last("agents")?.items?.[0]?.on === true);
    h.send({ cmd: "agent.message", to: "Rio", text: "status please" });
    await until(() => h.got.some((e) => e.ev === "notice" && e.msg === "Rio answered: all done here"));
    const asked = mock.requests.slice(before).find((r) => JSON.stringify(r.body.messages).includes(framed("you", "message", "status please", "web")));
    expect(told(asked.body)).toContain("# Who you are\nYou are Rio, a careful reviewer.");
    h.send({ cmd: "agent.stop", id: rio.id });
    await until(() => h.last("agents")?.items?.[0]?.on === false);
    await endHub(h.hub);
  }, 60_000);

  test("the person's Stop from a conversation list cancels that conversation's running turn by its id, and a second Stop before it ends is already off", async () => {
    const h = open();
    h.send({ cmd: "prompt", text: "a held answer please", qid: "held-1" });
    await until(() => mock.streaming() > 0 && h.got.some((e) => e.ev === "session"));
    h.send({ cmd: "sessions" });
    await until(() => h.last("sessions")?.items?.some((s: { running?: true }) => s.running));
    const running = h.last("sessions")!.items.find((s: { running?: true }) => s.running) as { id: string; title: string };
    h.send({ cmd: "agent.stop", id: running.id });
    h.send({ cmd: "agent.stop", id: running.id });
    await until(() => h.got.filter((e) => e.ev === "notice" && String(e.msg).startsWith(running.title)).length === 2);
    expect(h.got.filter((e) => e.ev === "notice" && String(e.msg).startsWith(running.title)).map((e) => e.msg)).toEqual([`${running.title} is off.`, `${running.title} is already off.`]);
    await until(() => h.got.some((e) => e.ev === "done"));
    const lists = h.got.filter((e) => e.ev === "agents").length;
    h.send({ cmd: "agents.list" });
    await until(() => h.got.filter((e) => e.ev === "agents").length > lists);
    expect(h.last("agents")!.items.find((a: { id: string }) => a.id === running.id)).toMatchObject({ on: false, busy: false });
    await endHub(h.hub);
  }, 60_000);

  test("Stop all never cancels a turn the person typed in an agent's own conversation: that turn finishes, then the agent is off", async () => {
    const h = open();
    h.send({ cmd: "agent.save", name: "Rio", soul: "You are Rio." });
    await until(() => h.last("agents")?.items?.length === 1);
    const rio = h.last("agents")!.items[0];
    h.send({ cmd: "agent.wake", id: rio.id });
    await until(() => h.last("agents")?.items?.[0]?.on === true);
    h.send({ cmd: "load", id: rio.id });
    const answered = mock.finished();
    h.send({ cmd: "prompt", text: "a held answer, typed by the person", qid: "typed-1" });
    await until(() => mock.streaming() > 0);
    h.send({ cmd: "agents.stop" });
    await until(() => h.got.some((e) => e.ev === "notice" && e.msg === "Stopped 1 agent."));
    mock.release();
    await until(() => mock.finished() > answered && h.got.some((e) => e.ev === "done"));
    expect(h.got.filter((e) => e.ev === "text").map((e) => e.text).join("")).toContain("answer that waits to be let go");
    expect(mock.requests.at(-1)!.body.messages.at(-1).content).toContain("typed by the person");
    await until(() => h.last("agent")?.item?.id === rio.id && h.last("agent")?.item?.on === false);
    await endHub(h.hub);
  }, 60_000);

  test("Stop all leaves an agent's conversation open as an ordinary one while the person's window is on it", async () => {
    const h = open();
    h.send({ cmd: "agent.save", name: "Rio", soul: "You are Rio." });
    await until(() => h.last("agents")?.items?.length === 1);
    const rio = h.last("agents")!.items[0];
    h.send({ cmd: "agent.wake", id: rio.id });
    await until(() => h.last("agents")?.items?.[0]?.on === true);
    h.send({ cmd: "load", id: rio.id });
    h.send({ cmd: "agents.stop" });
    await until(() => h.got.some((e) => e.ev === "notice" && e.msg === "Stopped 1 agent."));
    await until(() => h.last("agents")?.items?.[0]?.on === false);
    const dones = h.got.filter((e) => e.ev === "done").length;
    h.send({ cmd: "prompt", text: "a held answer, still here?", qid: "after-stop" });
    await until(() => mock.streaming() > 0);
    h.send({ cmd: "agent.stop", id: rio.id });
    await until(() => h.got.some((e) => e.ev === "notice" && (e.msg === "Rio is off." || e.msg === "Rio is already off.")));
    expect(h.got.filter((e) => e.ev === "notice" && (e.msg === "Rio is off." || e.msg === "Rio is already off.")).map((e) => e.msg)).toEqual(["Rio is off."]);
    await until(() => h.got.filter((e) => e.ev === "done").length > dones);
    await endHub(h.hub);
  }, 60_000);

  test("a Stop pressed while a turn is still starting cancels it once the turn begins; an archived running conversation is still found by its id", async () => {
    const h = open();
    h.send({ cmd: "prompt", text: "hello first", qid: "first" });
    await until(() => h.got.some((e) => e.ev === "done"));
    const id = h.got.findLast((e) => e.ev === "session")!.id as string;
    const dones = h.got.filter((e) => e.ev === "done").length;
    h.send({ cmd: "prompt", text: "a held answer that is stopped while it starts", qid: "second" });
    h.send({ cmd: "agent.stop", id });
    await until(() => h.got.some((e) => e.ev === "notice" && e.msg === "hello first is off."));
    await until(() => h.got.filter((e) => e.ev === "done").length > dones);
    h.send({ cmd: "prompt", text: "a held answer in an archived conversation", qid: "third" });
    await until(() => mock.streaming() > 0);
    h.send({ cmd: "archive", id, archived: true });
    h.send({ cmd: "agent.stop", id });
    await until(() => h.got.filter((e) => e.ev === "notice" && e.msg === "hello first is off.").length === 2);
    await until(() => h.got.filter((e) => e.ev === "done").length > dones + 1);
    await endHub(h.hub);
  }, 60_000);

  const conversation = async (h: ReturnType<typeof open>, title: string): Promise<string> => {
    const n = h.got.filter((e) => e.ev === "done").length;
    h.send({ cmd: "prompt", text: `hello ${title}`, qid: title });
    await until(() => h.got.filter((e) => e.ev === "done").length > n);
    h.send({ cmd: "sessions" });
    await until(() => h.last("sessions")?.items?.some((s: { title?: string }) => s.title?.includes(`hello ${title}`)));
    const id = h.last("sessions")!.items.find((s: { title?: string }) => s.title?.includes(`hello ${title}`)).id as string;
    h.send({ cmd: "rename", id, title });
    return id;
  };

  test("every conversation is an agent under its title, its id the conversation's, and agents saved before their first message sit beside them", async () => {
    const h = open();
    const farhan = await conversation(h, "FARHAN");
    h.send({ cmd: "new" });
    const joko = await conversation(h, "JOKO");
    h.send({ cmd: "agent.save", name: "Rio", soul: "You are Rio." });
    h.send({ cmd: "agents.list" });
    await until(() => (h.last("agents")?.items ?? []).length === 3);
    const items = h.last("agents")!.items as { id: string; name: string; on: boolean }[];
    expect(items.map((a) => a.name).sort()).toEqual(["FARHAN", "JOKO", "Rio"]);
    expect(items.find((a) => a.name === "FARHAN")!.id).toBe(farhan);
    expect(items.find((a) => a.name === "JOKO")!.id).toBe(joko);
    const rio = items.find((a) => a.name === "Rio")!.id;
    h.send({ cmd: "sessions" });
    await until(() => readFileSync(join(dirname(h.agentsDir), "sessions-meta.json"), "utf8").includes(rio));
    const before = mock.requests.length;
    h.send({ cmd: "prompt", text: "list the agents", qid: "list" });
    await until(() => mock.requests.length > before + 1);
    const result = JSON.stringify(mock.requests.slice(before).at(-1)!.body.messages.at(-1));
    expect(result).toContain("FARHAN");
    expect(result).toContain("Rio");
    await endHub(h.hub);
  }, 90_000);

  test("the open conversation messages another as its agent; the message wakes that agent in its own conversation; the answer comes back into the open one", async () => {
    const h = open();
    await conversation(h, "FARHAN");
    h.send({ cmd: "new" });
    await conversation(h, "JOKO");
    const done = h.got.filter((e) => e.ev === "done").length;
    const before = mock.requests.length;
    h.send({ cmd: "prompt", text: "message agent FARHAN check the logs", qid: "tell" });
    await until(() => h.got.filter((e) => e.ev === "done").length > done);
    await until(() => mock.requests.slice(before).some((r) => JSON.stringify(r.body.messages).includes(framed("FARHAN", "answer", "all done here"))));
    const woke = mock.requests.slice(before).find((r) => JSON.stringify(r.body.messages).includes(framed("JOKO", "message", "check the logs")))!;
    expect(JSON.stringify(woke.body.messages)).toContain("hello FARHAN");
    await endHub(h.hub);
  }, 90_000);

  test("a woken agent whose turn fails pushes why back to the asker as its answer, so the asker is never left with a blank or with nothing", async () => {
    const h = open();
    await conversation(h, "FARHAN");
    h.send({ cmd: "new" });
    await conversation(h, "JOKO");
    const before = mock.requests.length;
    h.send({ cmd: "prompt", text: "message agent FARHAN refuse the key", qid: "tell" });
    const why = framed("FARHAN", "answer", "I could not answer: the model endpoint answered 401: the key was refused");
    await until(() => mock.requests.slice(before).some((r) => JSON.stringify(r.body.messages).includes(why)), 60_000);
    await endHub(h.hub);
  }, 90_000);

  test("an agent whose conversation is open on screen is that same lane: a message from another agent is its next turn, and waking it starts no second engine", async () => {
    const h = open();
    const joko = await conversation(h, "JOKO");
    h.send({ cmd: "agent.save", name: "Rio", soul: "You are Rio." });
    await until(() => h.last("agents")?.items?.some((a: { name: string }) => a.name === "Rio"));
    const rio = h.last("agents")!.items.find((a: { name: string }) => a.name === "Rio").id as string;
    h.send({ cmd: "agent.wake", id: rio });
    h.send({ cmd: "agent.message", to: "Rio", text: "message agent JOKO please review the page" });
    const fromRio = agentMessage({ from: "Rio", kind: "message" }, "please review the page");
    await until(() => h.got.some((e) => e.ev === "user" && e.text === fromRio));
    expect(h.got.filter((e) => e.ev === "user" && e.text === fromRio).map((e) => [e.bg, e.from])).toEqual([[undefined, { agent: rio, name: "Rio" }]]);
    h.send({ cmd: "agent.wake", id: joko });
    await until(() => h.got.some((e) => e.ev === "notice" && e.msg === "JOKO is already on."));
    const sessions = mock.requests.filter((r) => JSON.stringify(r.body.messages).includes(framed("Rio", "message", "please review the page")));
    expect(sessions.every((r) => JSON.stringify(r.body.messages).includes("hello JOKO"))).toBe(true);
    await until(() => !existsSync(join(h.agentsDir, joko, "inbox.jsonl")));
    await endHub(h.hub);
  }, 90_000);

  test("the person keeps the team's task list from the page: add, edit, assign, delete; and answers a plan", async () => {
    const h = open();
    h.send({ cmd: "agent.save", name: "Rio", soul: "You are Rio.", team: "web", leader: true });
    h.send({ cmd: "agent.save", name: "Mia", soul: "You are Mia.", team: "web" });
    await until(() => h.last("agents")?.items?.length === 2);
    const mia = h.last("agents")!.items.find((a: { name: string }) => a.name === "Mia").id as string;
    const tasks = (): { number: number; subject: string; status: string; owner?: string; blockedBy: string[]; ready: boolean }[] => h.last("team.tasks")?.items ?? [];
    h.send({ cmd: "team.task.add", team: "web", subject: "Design the page" });
    h.send({ cmd: "team.task.add", team: "web", subject: "Build the page", body: "Use the tokens.", owner: mia, blockedBy: [1] });
    await until(() => tasks().length === 2);
    expect(tasks().map((t) => [t.number, t.subject, t.status, t.owner, t.ready])).toEqual([[1, "Design the page", "pending", undefined, true], [2, "Build the page", "pending", mia, false]]);
    h.send({ cmd: "team.task.update", team: "web", number: 1, subject: "Design the login page", status: "completed" });
    await until(() => tasks()[0]?.status === "completed");
    expect(tasks().map((t) => [t.subject, t.ready])).toEqual([["Design the login page", false], ["Build the page", true]]);
    h.send({ cmd: "team.task.update", team: "web", number: 2, owner: "" });
    await until(() => tasks()[1]?.owner === undefined);
    h.send({ cmd: "team.task.update", team: "web", number: 2, status: "deleted" });
    await until(() => tasks()[1]?.status === "deleted");
    h.send({ cmd: "team.task.update", team: "web", number: 9, status: "completed" });
    await until(() => h.got.some((e) => e.ev === "error" && e.msg === "There is no task 9 in the web team."));
    h.send({ cmd: "agent.answer", id: mia, accept: true });
    await until(() => h.got.some((e) => e.ev === "notice" && e.msg === "Nothing from Mia waits for your answer."));
    await endHub(h.hub);
  }, 60_000);

  test("a leader spawns a helper: a new conversation titled with its name, in the team leader's team, woken with its task", async () => {
    const h = open();
    h.send({ cmd: "agent.save", name: "Rio", soul: "You are Rio.", team: "web", leader: true });
    await until(() => h.last("agents")?.items?.length === 1);
    const rio = h.last("agents")!.items[0].id as string;
    h.send({ cmd: "agent.wake", id: rio });
    h.send({ cmd: "agent.message", to: "Rio", text: "spawn agent Mia to check the login page" });
    await until(() => h.last("agents")?.items?.some((a: { name: string; on: boolean }) => a.name === "Mia" && a.on));
    const mia = h.last("agents")!.items.find((a: { name: string }) => a.name === "Mia");
    expect(mia).toMatchObject({ team: "web", on: true });
    expect(JSON.parse(readFileSync(join(dirname(h.agentsDir), "teams", "web", "team.json"), "utf8"))).toEqual({ leader: rio, members: [rio, mia.id] });
    expect(JSON.parse(readFileSync(join(dirname(h.agentsDir), "sessions-meta.json"), "utf8")).titles[mia.id]).toBe("Mia");
    await until(() => mock.requests.some((r) => JSON.stringify(r.body.messages).includes(framed("Rio", "task_assignment", "Task 1: check the login page", "web"))));
    await endHub(h.hub);
  }, 60_000);

  test("an agent in no team that spawns a helper forms its team in that one tool call, and the helper runs", async () => {
    const h = open();
    h.send({ cmd: "agent.save", name: "Rio", soul: "You are Rio." });
    await until(() => h.last("agents")?.items?.length === 1);
    const rio = h.last("agents")!.items[0].id as string;
    h.send({ cmd: "agent.wake", id: rio });
    const before = mock.requests.length;
    h.send({ cmd: "agent.message", to: "Rio", text: "spawn agent Mia to check the login page" });
    await until(() => h.last("agents")?.items?.some((a: { name: string; on: boolean }) => a.name === "Mia" && a.on));
    expect(JSON.parse(readFileSync(join(dirname(h.agentsDir), "teams", "Rio", "team.json"), "utf8"))).toMatchObject({ leader: rio });
    await until(() => mock.requests.slice(before).some((r) => JSON.stringify(r.body.messages.at(-1)).includes("The Rio team is formed, led by Rio. Mia joined the Rio team.")));
    expect(mock.requests.slice(before).filter((r) => JSON.stringify(r.body.messages).includes(JSON.stringify(h.work).slice(1, -1)) && JSON.stringify(r.body.messages.at(-1)).includes("tool_call_id")).length).toBe(1);
    await endHub(h.hub);
  }, 60_000);

  test("a turn starting and ending pushes that conversation's agent item, working then idle; a plain conversation joins a team by name alone", async () => {
    const h = open();
    const joko = await conversation(h, "JOKO");
    const items = (): { id: string; busy: boolean; on: boolean }[] => h.got.filter((e) => e.ev === "agent").map((e) => e.item);
    const seen = items().length;
    h.send({ cmd: "prompt", text: "hello again", qid: "again" });
    await until(() => items().slice(seen).some((i) => i.id === joko && !i.busy) && items().slice(seen).some((i) => i.id === joko && i.busy));
    expect(items().slice(seen).filter((i) => i.id === joko).map((i) => i.busy)).toEqual([true, false]);
    h.send({ cmd: "agent.save", id: joko, name: "JOKO", team: "web" });
    await until(() => h.last("agents")?.items?.some((a: { id: string; team?: string }) => a.id === joko && a.team === "web"));
    await endHub(h.hub);
  }, 60_000);

  test("an agent with no folder, woken by a message, works where the conversation that messaged it works, not where the hub started, and keeps that folder", async () => {
    const h = open(), project = tempDir();
    dirs.push(project);
    const seen: Ev[] = [];
    const window = h.hub.attach({ owner: true, send: (line) => { seen.push(JSON.parse(String(line))); } }, 0);
    window.command(JSON.stringify({ cmd: "view", folder: project }));
    await until(() => seen.some((e) => e.ev === "viewing" && e.folder === project));
    h.send({ cmd: "agent.save", name: "FARHAN", soul: "You are FARHAN." });
    await until(() => h.last("agents")?.items?.some((a: { name: string }) => a.name === "FARHAN"));
    const farhan = h.last("agents")!.items.find((a: { name: string }) => a.name === "FARHAN").id as string;
    const before = mock.requests.length;
    window.command(JSON.stringify({ cmd: "prompt", text: "message agent FARHAN where are you working", qid: "tell-farhan" }));
    await until(() => readFileSync(join(h.agentsDir, farhan, "AGENT.md"), "utf8").includes(`folder: ${project}`));
    const ranBash = (r: { body: { messages: { role: string; tool_calls?: { function: { name: string } }[] }[] } }): boolean => r.body.messages.at(-1)?.role === "tool" && r.body.messages.at(-2)?.tool_calls?.[0]?.function.name === "Bash";
    await until(() => mock.requests.slice(before).some(ranBash));
    const ran = String((mock.requests.slice(before).find(ranBash)!.body.messages.at(-1) as { content: unknown }).content);
    expect(ran).toContain(basename(project));
    expect(ran).not.toContain(basename(h.work));
    window.detach();
    await endHub(h.hub);
  }, 60_000);

  test("the person's own conversation is offered the Agents tool", async () => {
    const h = open();
    h.send({ cmd: "agent.save", name: "Mia", soul: "You are Mia." });
    await until(() => h.last("agents")?.items?.length === 1);
    const before = mock.requests.length;
    h.send({ cmd: "prompt", text: "hello", qid: "q1" });
    await until(() => h.got.some((e) => e.ev === "done"));
    const tools = (mock.requests.slice(before)[0]?.body.tools ?? []).map((t: { function: { name: string } }) => t.function.name);
    expect(tools).toContain("Agents");
    await endHub(h.hub);
  }, 60_000);

  test("a command the page sends with a wrong field is refused before anything is written", async () => {
    const h = open();
    const before = existsSync(h.agentsDir) ? readdirSync(h.agentsDir) : [];
    h.send({ cmd: "agent.save", name: "Rio", soul: "x", reply: "shout" });
    await until(() => h.got.some((e) => e.ev === "error"));
    expect(existsSync(h.agentsDir) ? readdirSync(h.agentsDir) : []).toEqual(before);
    await endHub(h.hub);
  }, 30_000);

  test("removing an agent's conversation removes the agent: its folder, its place in the team and its row", async () => {
    const h = open();
    h.send({ cmd: "agent.save", name: "Rio", soul: "x", team: "web", leader: true });
    h.send({ cmd: "agent.save", name: "Mia", soul: "y", team: "web" });
    await until(() => h.last("agents")?.items?.length === 2);
    const rio = h.last("agents")!.items.find((a: { name: string }) => a.name === "Rio").id as string;
    h.send({ cmd: "remove", id: rio });
    await until(() => h.last("agents")?.items?.length === 1);
    expect(h.last("agents")!.items.map((a: { name: string; team?: string; leader?: true }) => [a.name, a.team, a.leader])).toEqual([["Mia", "web", undefined]]);
    expect(existsSync(join(h.agentsDir, rio))).toBe(false);
    await endHub(h.hub);
  }, 30_000);

  test("an agent of the earlier release that has no name is carried over by its folder's name and only logged", async () => {
    const h = open({}, { models: {} }, (agents) => { mkdirSync(join(agents, "bad00002"), { recursive: true }); writeFileSync(join(agents, "bad00002", "AGENT.md"), "no profile here\n"); });
    h.send({ cmd: "agents.list" });
    await until(() => h.last("agents")?.items?.some((a: { name: string }) => a.name === "bad00002") === true);
    expect(h.err()).toContain("The agent kept in the folder bad00002 had no name, so it is carried over as bad00002.");
    expect(h.got.filter((e) => e.ev === "notice" && String(e.msg).includes("bad00002"))).toEqual([]);
    await endHub(h.hub);
  }, 30_000);

  const savedAgent = async (h: ReturnType<typeof open>, fields: { name: string; [field: string]: unknown }): Promise<string> => {
    h.send({ cmd: "agent.save", soul: `You are ${fields.name}.`, ...fields });
    await until(() => h.last("agents")?.items?.some((a: { name: string }) => a.name === fields.name));
    return h.last("agents")!.items.find((a: { name: string }) => a.name === fields.name).id as string;
  };
  const askedWith = (text: string) => mock.requests.filter((r) => JSON.stringify(r.body.messages).includes(text));

  test("an agent marked plan first whose conversation is open on screen gets a message in plan mode", async () => {
    const h = open();
    const joko = await conversation(h, "JOKO");
    h.send({ cmd: "agent.save", id: joko, name: "JOKO", plan: true });
    await savedAgent(h, { name: "Rio" });
    h.send({ cmd: "agent.message", to: "Rio", text: "message agent JOKO please change the page" });
    const fromRio = framed("Rio", "message", "please change the page");
    await until(() => askedWith(fromRio).length > 0);
    expect(String(askedWith(fromRio)[0].body.messages[0].content)).toContain("PLAN MODE");
    await endHub(h.hub);
  }, 90_000);

  test("a helper spawned with a model and an effort runs its lane on that model at that effort", async () => {
    const h = open({}, { default: "main", models: { main: { baseUrl: mock.url, model: "mock-model" }, quick: { baseUrl: mock.url, model: "quick-model", efforts: ["low", "high"] } } });
    await savedAgent(h, { name: "Rio", team: "web", leader: true });
    h.send({ cmd: "agent.message", to: "Rio", text: "spawn agent Mia on quick at high to check the signup page" });
    const task = framed("Rio", "task_assignment", "Task 1: check the signup page", "web");
    await until(() => askedWith(task).length > 0);
    expect(askedWith(task).map((r) => [r.body.model, r.body.reasoning_effort])).toEqual([["quick-model", "high"]]);
    expect(new Set(askedWith("spawn agent Mia on quick").map((r) => r.body.model))).toEqual(new Set(["mock-model"]));
    expect(readFileSync(join(h.agentsDir, h.last("agents")!.items.find((a: { name: string }) => a.name === "Mia").id, "AGENT.md"), "utf8")).toContain("model: quick\neffort: high\n");
    await endHub(h.hub);
  }, 90_000);

  test("an agent's turns get exactly the skills its profile names", async () => {
    const h = open();
    for (const name of ["alpha", "beta"]) {
      mkdirSync(join(dirname(h.agentsDir), "skills", name), { recursive: true });
      writeFileSync(join(dirname(h.agentsDir), "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: The ${name} way\n---\nDo it the ${name} way.\n`);
    }
    await savedAgent(h, { name: "Rio", skills: ["alpha"] });
    h.send({ cmd: "agent.message", to: "Rio", text: "status please" });
    const asked = framed("you", "message", "status please");
    await until(() => askedWith(asked).length > 0);
    const system = told(askedWith(asked)[0].body);
    expect(system).toContain("- alpha: The alpha way");
    expect(system).not.toContain("beta");
    await endHub(h.hub);
  }, 90_000);

  test("a message wakes an agent that is off, and in ask mode its automatic reply asks the person before it changes a file", async () => {
    const h = open({ mode: "ask" });
    await savedAgent(h, { name: "Rio", folder: h.work });
    const file = join(h.work, "auto.txt");
    h.send({ cmd: "agent.message", to: "Rio", text: `write ${file}` });
    await until(() => h.got.some((e) => e.ev === "approval"));
    expect(h.got.find((e) => e.ev === "approval")).toMatchObject({ tool: expect.any(String) });
    expect(existsSync(file)).toBe(false);
    expect(h.got.some((e) => e.ev === "notice" && e.msg === "Sent to Rio.")).toBe(true);
    await endHub(h.hub);
  }, 90_000);

  test("the screens' commands: a picture set, read and cleared; the team conversation; the person's feed; stop everything", async () => {
    const h = open();
    const rio = await savedAgent(h, { name: "Rio", team: "web", leader: true });
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]).toString("base64");
    h.send({ cmd: "agent.picture.set", id: rio, data: Buffer.from("not a picture").toString("base64") });
    await until(() => h.got.some((e) => e.ev === "error" && e.msg === "A picture is a jpg, png, webp or gif."));
    h.send({ cmd: "agent.picture.set", id: rio, data: png });
    await until(() => typeof h.last("agents")?.items?.[0]?.picture === "string");
    h.send({ cmd: "agent.picture.read", id: rio });
    await until(() => h.got.some((e) => e.ev === "agent.picture"));
    expect(h.last("agent.picture")).toMatchObject({ ev: "agent.picture", id: rio, mime: "image/png", data: png });
    h.send({ cmd: "agent.picture.clear", id: rio });
    await until(() => h.last("agents")!.items[0].picture === undefined);
    expect(h.got.filter((e) => e.ev === "notice" && /picture/.test(String(e.msg)))).toEqual([]);
    h.send({ cmd: "team.say", team: "web", text: "who is free?" });
    await until(() => h.got.some((e) => e.ev === "team.conversation" && e.items.some((l: { from: string }) => l.from === "Rio")));
    h.send({ cmd: "team.conversation", team: "web" });
    await until(() => h.got.some((e) => e.ev === "team.conversation" && !e.added));
    expect(h.got.find((e) => e.ev === "team.conversation" && !e.added)!.items.map((l: { from: string; text: string }) => [l.from, l.text])).toEqual([["you", "who is free?"], ["Rio", "all done here"]]);
    await savedAgent(h, { name: "Mia" });
    h.send({ cmd: "agent.message", to: "Mia", text: "held" });
    await until(() => h.last("agents")?.items?.some((a: { name: string; busy: boolean }) => a.name === "Mia" && a.busy));
    h.send({ cmd: "agents.feed" });
    await until(() => h.got.some((e) => e.ev === "agents.feed" && !e.added));
    expect(h.got.find((e) => e.ev === "agents.feed" && !e.added)!.items.map((l: { to: string; kind: string }) => [l.to, l.kind])).toEqual([["Mia", "message"], ["Mia", "wake"]]);
    const seen = h.got.length;
    h.send({ cmd: "agents.stop" });
    await until(() => h.got.some((e) => e.ev === "notice" && /^Stopped \d agents?\.$/.test(e.msg)));
    await until(() => h.got.slice(seen).some((e) => e.ev === "agent" && e.item.name === "Mia" && !e.item.on && !e.item.busy));
    await endHub(h.hub);
  }, 90_000);

  test("the agents list carries this computer's models a profile can name, with the effort levels each supports; locked ones and local ones not running are left out", async () => {
    const h = open({}, { default: "main", models: { main: { baseUrl: mock.url, model: "mock-model" }, quick: { baseUrl: mock.url, model: "quick-model", efforts: ["low", "high"] }, soon: { baseUrl: mock.url, model: "soon-model", display: { locked: true } }, mine: { local: { repo: "org/repo", file: "m.gguf", window: 8192 }, model: "mine-model" } } });
    h.send({ cmd: "agents.list" });
    await until(() => h.got.some((e) => e.ev === "agents"));
    expect(h.last("agents")!.models).toEqual([{ id: "main", name: "mock-model" }, { id: "quick", name: "quick-model", efforts: ["low", "high"] }]);
    await endHub(h.hub);
  }, 30_000);

  test("a conversation is its agent when the person opens it too: its soul, role, skills, model and effort apply to the person's own turns; the person's later model choice stays", async () => {
    const h = open({}, { default: "main", models: { main: { baseUrl: mock.url, model: "mock-model" }, quick: { baseUrl: mock.url, model: "quick-model", efforts: ["low", "high"] } } });
    for (const name of ["alpha", "beta"]) {
      mkdirSync(join(dirname(h.agentsDir), "skills", name), { recursive: true });
      writeFileSync(join(dirname(h.agentsDir), "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: The ${name} way\n---\nDo it the ${name} way.\n`);
    }
    const joko = await conversation(h, "JOKO");
    h.send({ cmd: "agent.save", id: joko, name: "JOKO", soul: "You are JOKO, a careful tester.", role: "tester", skills: ["alpha"], model: "quick", effort: "high" });
    await until(() => h.last("agents")?.items?.some((a: { id: string; role?: string }) => a.id === joko && a.role === "tester"));
    const done = h.got.filter((e) => e.ev === "done").length;
    h.send({ cmd: "prompt", text: "own turn one", qid: "own1" });
    await until(() => h.got.filter((e) => e.ev === "done").length > done);
    const asked = askedWith("own turn one")[0];
    const system = told(asked.body).match(/<navvied-note>[\s\S]*?<\/navvied-note>/g)!.at(-1)!;
    expect(system).toContain("# Who you are\nYou are JOKO, a careful tester.");
    expect(system).toContain("Your role: tester.");
    expect(system).toContain("- alpha: The alpha way");
    expect(system).not.toContain("beta");
    expect([asked.body.model, asked.body.reasoning_effort]).toEqual(["quick-model", "high"]);
    const switched = h.got.length;
    h.send({ cmd: "model", id: "main" });
    await until(() => h.got.slice(switched).some((e) => e.ev === "caps" && e.models?.some((m: { id: string; current?: boolean }) => m.id === "main" && m.current)));
    h.send({ cmd: "prompt", text: "own turn two", qid: "own2" });
    await until(() => askedWith("own turn two").length > 0);
    expect(askedWith("own turn two")[0].body.model).toBe("mock-model");
    await endHub(h.hub);
  }, 90_000);
});
