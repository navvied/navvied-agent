import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentProfiles, GO_ON, TeamBook } from "@navvied/engine";
import type { EngineEvent } from "@navvied/protocol";
import { AgentDesk, NOT_REACHABLE_SAID, PERSON_CALLER, type Away, type AwayMessage, type AwaySaid, type Conversation, type Handed } from "../src/agent-desk.ts";
import { createHub } from "../src/commands/hub.ts";
import { openTurnsDir } from "../src/config.ts";
import { DeskBook } from "../src/desk-book.ts";
import { LETTER_KEPT_MS } from "../src/letters.ts";
import { turnFailure } from "../src/unattended.ts";
import { endHub, fakeIO, remove, startMockModel, tempDir, until } from "./helpers.ts";

const dirs: string[] = [];
let mock: ReturnType<typeof startMockModel>;
beforeAll(() => { mock = startMockModel(); });
afterAll(() => { mock.stop(); dirs.forEach(remove); });
const place = (): string => { const dir = mkdtempSync(join(tmpdir(), "navvied-kept-")); dirs.push(dir); return dir; };

const PEOPLE = ["Rio", "Mia", "Ken"];
const idOf = (name: string): string => `c-${name.toLowerCase()}`;
const never = (_what: string, error: unknown): void => { throw error; };

function desk(dir: string, o: { away?: Away; now?: () => number; retryMs?: readonly number[] } = {}) {
  const profiles = new AgentProfiles(join(dir, "agents")), conversations: Conversation[] = PEOPLE.map((title) => ({ id: idOf(title), title }));
  const handed: (Handed & { to: string })[] = [], busy = new Set<string>(), queued = new Map<string, string[]>(), toPerson: string[] = [], said: EngineEvent[] = [], watched: string[][] = [];
  const at = new AgentDesk({
    profiles, teams: new TeamBook(join(dir, "teams")), conversations: () => conversations, say: (e) => { said.push(e); }, noted: never, stateRetryMs: o.retryMs ?? [], watch: (computers) => { watched.push([...computers]); },
    book: new DeskBook(join(dir, "under-way.json"), never), ...(o.away ? { away: o.away } : {}), ...(o.now ? { now: o.now } : {}),
    host: { start: (a) => ({ prompt: (m) => { handed.push({ ...m, to: a.name }); if (busy.has(a.name)) { queued.set(a.name, [...queued.get(a.name) ?? [], m.qid]); return; } busy.add(a.name); at.turnTook(a.id, [m.qid]); }, stop: () => { busy.delete(a.name); }, busy: () => busy.has(a.name) }), toPerson: (text) => { toPerson.push(text); } },
  });
  const act = (name: string, r: Parameters<ReturnType<AgentDesk["controlFor"]>["act"]>[0]) => at.controlFor({ id: idOf(name), person: false }).act(r);
  return {
    at, handed, toPerson, said, watched, profiles, act,
    message: (from: string, to: string, text: string) => act(from, { action: "message", to, text }),
    end: (name: string, text: string) => {
      const next = queued.get(name) ?? [];
      queued.delete(name);
      if (!next.length) busy.delete(name);
      at.turnEnded(idOf(name), text);
      if (next.length) at.turnTook(idOf(name), next);
    },
    texts: (name: string) => handed.filter((h) => h.to === name).map((h) => h.text),
  };
}
const inboxOf = (dir: string, name: string): string => join(dir, "agents", idOf(name), "inbox.jsonl");

describe("a crash loses no message between agents", () => {
  test("what an agent was working on and what waited for it are taken up at the next start, in order, and each is answered once", () => {
    const dir = place(), first = desk(dir);
    first.message("Ken", "Mia", "count the files");
    first.message("Rio", "Mia", "check the links");
    expect(first.texts("Mia")).toHaveLength(2);
    const next = desk(dir);
    next.at.resume();
    expect(next.texts("Mia")).toHaveLength(2);
    expect(next.texts("Mia")[0]).toContain("You were stopped part-way through this");
    expect(next.texts("Mia")[0]).toContain("count the files");
    next.end("Mia", "42 files");
    expect(next.texts("Ken")[0]).toContain("42 files");
    expect(next.texts("Mia")[1]).toContain("check the links");
    expect(next.texts("Mia")[1]).not.toContain("You were stopped");
    next.end("Mia", "all fine");
    expect(next.texts("Rio")[0]).toContain("all fine");
    expect(existsSync(inboxOf(dir, "Mia"))).toBe(false);
  });

  test("an answer an agent was reading is not lost either", () => {
    const dir = place(), first = desk(dir);
    first.message("Ken", "Mia", "count the files");
    first.end("Mia", "42 files");
    expect(first.texts("Ken")).toHaveLength(1);
    const next = desk(dir);
    next.at.resume();
    expect(next.texts("Ken")[0]).toContain("42 files");
    next.end("Ken", "noted");
    expect(existsSync(inboxOf(dir, "Ken"))).toBe(false);
  });

  test("a message that brings the program down three times is given up, and who asked is told", () => {
    const dir = place();
    desk(dir).message("Ken", "Mia", "count the files");
    for (let n = 0; n < 2; n++) { const again = desk(dir); again.at.resume(); expect(again.texts("Mia")).toHaveLength(1); }
    const last = desk(dir);
    last.at.resume();
    expect(last.texts("Mia")).toEqual([]);
    expect(last.texts("Ken")[0]).toContain("I was cut off three times");
    expect(last.at.view().items.find((a) => a.name === "Mia")).toMatchObject({ on: false });
    expect(existsSync(inboxOf(dir, "Mia"))).toBe(false);
  });

  test("a clean close does not count as a crash", () => {
    const dir = place();
    desk(dir).message("Ken", "Mia", "count the files");
    for (let n = 0; n < 5; n++) { const again = desk(dir); again.at.resume(); expect(again.texts("Mia")).toHaveLength(1); again.at.stopAll(); }
  });

  test("the inbox is readable by its owner only", () => {
    const dir = place();
    desk(dir).message("Ken", "Mia", "count the files");
    if (process.platform !== "win32") expect(statSync(inboxOf(dir, "Mia")).mode & 0o777).toBe(0o600);
  });

  test("the same message again while the first is unanswered is not sent twice; after the answer it is", () => {
    const d = desk(place());
    expect(d.message("Ken", "Mia", "count the files")).toBe("Sent to Mia.");
    expect(d.message("Ken", "Mia", "count the files")).toBe("Mia already has this message and has not finished it, so it was not sent again.");
    expect(d.message("Rio", "Mia", "count the files")).toBe("Sent to Mia.");
    expect(d.texts("Mia")).toHaveLength(2);
    d.end("Mia", "42 files");
    d.end("Mia", "42 files");
    expect(d.message("Ken", "Mia", "count the files")).toBe("Sent to Mia.");
  });

  test("a plan that waits for approval still waits after a crash, and once approved the agent may change files", () => {
    const dir = place(), first = desk(dir);
    first.profiles.save({ id: idOf("Mia"), name: "Mia", soul: "", plan: true });
    first.message("Ken", "Mia", "tidy the styles");
    first.act("Mia", { action: "plan", text: "rename two files" });
    first.end("Mia", "waiting");
    const next = desk(dir);
    next.at.resume();
    expect(next.at.asksEvent()).toMatchObject({ items: [{ from: "Mia", kind: "plan", text: "rename two files" }] });
    expect(next.at.answer(idOf("Mia"), true)).toBe("Mia's plan is approved.");
    expect(next.handed.at(-1)).toMatchObject({ to: "Mia", mode: "usual" });
    expect(desk(dir).at.asksEvent()).toMatchObject({ items: [] });
  });

  test("notes that are damaged are set aside and told, and the desk goes on", () => {
    const dir = place(), told: unknown[] = [];
    writeFileSync(join(dir, "under-way.json"), "{ not json");
    const book = new DeskBook(join(dir, "under-way.json"), (_what, error) => { told.push(error); });
    expect(book.read().letters).toEqual([]);
    expect(told).toHaveLength(1);
    expect(readdirSync(dir).some((name) => name.startsWith("under-way.json.damaged-"))).toBe(true);
  });
});

describe("whether an answer is whole", () => {
  test("an error the turn got over is not told; one that ended it is, also behind words", () => {
    const turn: EngineEvent[] = [{ ev: "error", msg: "the model server was busy." }];
    expect(turnFailure(turn, "end_turn", "42 files")).toBeUndefined();
    expect(turnFailure(turn, "end_turn", " ")).toBe("the model server was busy.");
    expect(turnFailure(turn, "error", "Let me look")).toBe("the model server was busy.");
    expect(turnFailure([], "max_tokens", "Let me look")).toBe("the turn ended (max_tokens).");
  });
});

describe("a computer that can not be reached", () => {
  const other = (reach: { up: boolean; ackLost?: boolean }, got: AwayMessage[], receive?: (m: AwayMessage) => Promise<AwaySaid>): Away => ({
    list: async () => [{ id: "hp", name: "HP", reachable: true, items: [{ id: "ana-1", name: "Ana", on: true, busy: false }] }],
    names: async () => new Map([["hp", "HP"]]),
    here: async () => "Here",
    message: async (_computer, m) => {
      if (!reach.up) return { ok: false, msg: `HP${NOT_REACHABLE_SAID}`, delivery: "unknown" };
      got.push(m);
      const said = await receive?.(m) ?? { ok: true, msg: "Sent to Ana." };
      return reach.ackLost ? { ok: false, msg: `HP${NOT_REACHABLE_SAID}`, delivery: "unknown" } : said;
    },
    request: async () => ({ ok: true, msg: "" }),
  });
  const LATER = "HP is not reachable. Your message is kept and goes out by itself once it is.";

  test("gets its messages in order as soon as it is back, also after a crash here, and its answer is still accepted", async () => {
    const dir = place(), reach = { up: false }, got: AwayMessage[] = [], first = desk(dir, { away: other(reach, got) });
    expect(await first.message("Ken", "Ana on HP", "one")).toBe(LATER);
    expect(await first.message("Ken", "Ana on HP", "two")).toBe(LATER);
    expect(await first.message("Ken", "Ana on HP", "two")).toBe("Ana on HP already has this message and has not finished it, so it was not sent again.");
    expect(first.watched.at(-1)).toContain("hp");
    const next = desk(dir, { away: other(reach, got) });
    next.at.resume();
    reach.up = true;
    void next.at.presence("hp", true);
    await until(() => got.length === 2);
    expect(got.map((m) => m.text)).toEqual(["one", "two"]);
    expect(await next.at.receive({ to: idOf("Ken"), from: "Ana", sender: "ana-1", text: "done", reply: true, thread: got[0]!.thread! }, "hp")).toEqual({ ok: true, msg: "Sent to Ken." });
    expect(next.texts("Ken")[0]).toContain("done");
  });

  test("a message whose receipt was lost is sent again and still read once", async () => {
    const there = desk(place(), { away: other({ up: true }, []) }), got: AwayMessage[] = [], reach = { up: true, ackLost: true };
    const here = desk(place(), { away: other(reach, got, (m) => there.at.receive({ ...m, to: idOf("Mia") }, "here")), retryMs: [0] });
    expect(await here.message("Ken", "Ana on HP", "count the files")).toBe(LATER);
    await until(() => got.length === 2);
    reach.ackLost = false;
    void here.at.presence("hp", true);
    await until(() => got.length === 3);
    expect(there.texts("Mia")).toHaveLength(1);
  });

  test("an answer that could not be handed over goes out when the asker's computer is back", async () => {
    const dir = place(), reach = { up: false }, got: AwayMessage[] = [], d = desk(dir, { away: other(reach, got) });
    await d.at.receive({ to: idOf("Mia"), from: "Ana", sender: "ana-1", text: "count the files", thread: "a".repeat(32) }, "hp");
    d.end("Mia", "42 files");
    const next = desk(dir, { away: other(reach, got) });
    reach.up = true;
    next.at.resume();
    await until(() => got.length === 1);
    expect(got[0]).toMatchObject({ to: "ana-1", text: "42 files", reply: true, thread: "a".repeat(32) });
  });

  test("after a day the sender is told, and what is refused later is told too", async () => {
    const clock = { at: 1_000 }, dir = place(), reach = { up: false }, d = desk(dir, { away: other(reach, []), now: () => clock.at });
    await d.message("Ken", "Ana on HP", "count the files");
    clock.at += LETTER_KEPT_MS;
    void d.at.presence("hp", true);
    await until(() => d.texts("Ken").length === 1);
    expect(d.texts("Ken")[0]).toContain("could not be reached for 24 hours");
    expect(d.texts("Ken")[0]).toContain("count the files");
    const refused = desk(place(), { away: other(reach, [], async () => ({ ok: false, msg: "Ana is gone.", delivery: "refused" })) });
    await refused.message("Ken", "Ana on HP", "hello");
    reach.up = true;
    void refused.at.presence("hp", true);
    await until(() => refused.texts("Ken").length === 1);
    expect(refused.texts("Ken")[0]).toContain("Your message was refused: Ana is gone.");
  });

  test("the person's own message is told to the person", async () => {
    const clock = { at: 1_000 }, d = desk(place(), { away: other({ up: false }, []), now: () => clock.at });
    await d.at.controlFor(PERSON_CALLER).act({ action: "message", to: "Ana on HP", text: "hello" });
    clock.at += LETTER_KEPT_MS;
    void d.at.presence("hp", true);
    await until(() => d.toPerson.length === 1);
    expect(d.toPerson[0]).toContain("could not be reached for 24 hours");
  });
});

describe("a crash loses no message of the person", () => {
  type Ev = { ev: string; id?: string; text?: string; qid?: string };
  const started = (state: string, work: string) => {
    const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" };
    const hub = createHub({ json: false, yes: false, thinking: false, cwd: work }, fakeIO({ env }).io, { watch: false, engine: true });
    const got: Ev[] = [], window = hub.attach({ owner: true, send: (line) => { got.push(JSON.parse(String(line)) as Ev); } }, 0);
    return { env, hub, got, send: (cmd: object) => { window.command(JSON.stringify(cmd)); } };
  };
  const waitingIn = (state: string): string[] => { const dir = openTurnsDir({ XDG_STATE_HOME: state }); return existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".waiting.json")) : []; };
  const tellsInOrder = async (state: string, work: string, id: string): Promise<void> => {
    const next = started(state, work);
    await until(() => waitingIn(state).length === 0);
    await until(() => readdirSync(openTurnsDir(next.env)).length === 0);
    next.send({ cmd: "load", id });
    await until(() => next.got.some((e) => e.ev === "loaded" && JSON.stringify(e).includes("second thing")));
    const all = JSON.stringify(next.got.findLast((e) => e.ev === "loaded"));
    expect(all.indexOf(GO_ON)).toBeGreaterThan(-1);
    expect(all.indexOf("first thing")).toBeGreaterThan(all.indexOf(GO_ON));
    expect(all.indexOf("second thing")).toBeGreaterThan(all.indexOf("first thing"));
    expect(all.split("first thing")).toHaveLength(2);
    await endHub(next.hub);
  };

  test("messages that waited are read after the work that was cut, in order and once, after a crash and after a clean close", async () => {
    const state = tempDir(), work = tempDir(), crashed = tempDir();
    dirs.push(state, work, crashed);
    const h = started(state, work);
    h.send({ cmd: "prompt", text: "a slow answer please", qid: "q1", mode: "edits" });
    await until(() => h.got.some((e) => e.ev === "text"));
    h.send({ cmd: "prompt", text: "first thing", qid: "q3" });
    h.send({ cmd: "prompt", text: "second thing", qid: "q4" });
    await until(() => h.got.filter((e) => e.ev === "queued").length === 2);
    const id = h.got.find((e) => e.ev === "session")!.id!, kept = JSON.parse(readFileSync(join(openTurnsDir(h.env), waitingIn(state)[0]!), "utf8")) as { items: { command: { text: string } }[] };
    expect(kept.items.map((w) => w.command.text)).toEqual(["first thing", "second thing"]);
    cpSync(state, crashed, { recursive: true });
    await h.hub.stop();
    expect(h.got.some((e) => e.ev === "dropped")).toBe(false);
    expect(waitingIn(state)).toHaveLength(1);
    await Promise.all([tellsInOrder(crashed, work, id), tellsInOrder(state, work, id)]);
  }, 60_000);

  test("a new order is kept too, and is the order after a crash", async () => {
    const state = tempDir(), work = tempDir(), crashed = tempDir();
    dirs.push(state, work, crashed);
    const h = started(state, work);
    h.send({ cmd: "prompt", text: "run the command: sleep 5", qid: "q1", mode: "auto" });
    await until(() => h.got.some((e) => e.ev === "tool"));
    h.send({ cmd: "prompt", text: "second thing", qid: "q3" });
    h.send({ cmd: "prompt", text: "first thing", qid: "q4" });
    await until(() => h.got.filter((e) => e.ev === "queued").length === 2);
    h.send({ cmd: "queue.order", qids: ["q4", "q3"] });
    await until(() => h.got.some((e) => e.ev === "queue.order"));
    expect(h.got.find((e) => e.ev === "queue.order")).toMatchObject({ qids: ["q4", "q3"] });
    const id = h.got.find((e) => e.ev === "session")!.id!;
    cpSync(state, crashed, { recursive: true });
    await Promise.all([h.hub.stop(), tellsInOrder(crashed, work, id)]);
  }, 60_000);

  test("a message taken back is not kept", async () => {
    const state = tempDir(), work = tempDir();
    dirs.push(state, work);
    const h = started(state, work);
    h.send({ cmd: "prompt", text: "a slow answer please", qid: "q1" });
    await until(() => h.got.some((e) => e.ev === "text"));
    h.send({ cmd: "prompt", text: "never mind", qid: "q2" });
    await until(() => waitingIn(state).length === 1);
    h.send({ cmd: "unsend", qid: "q2" });
    await until(() => waitingIn(state).length === 0);
    await endHub(h.hub);
  });
});
