import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createHub } from "../src/commands/hub.ts";
import { openTurnsDir } from "../src/config.ts";
import { GO_ON } from "@navvied/engine";
import { OpenTurns, type OpenTurn } from "../src/open-turns.ts";
import { endHub, fakeIO, remove, startMockModel, tempDir, until } from "./helpers.ts";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(() => { mock.stop(); dirs.forEach(remove); });
const temp = (): string => { const dir = tempDir(); dirs.push(dir); return dir; };

type Ev = { ev: string; id?: string; text?: string; mode?: string; bg?: string };
const started = (state: string, work: string, engine = true) => {
  const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" };
  const hub = createHub({ json: false, yes: false, thinking: false, cwd: work }, fakeIO({ env }).io, { watch: false, ...(engine ? { engine: true } : {}) });
  const got: Ev[] = [];
  const window = hub.attach({ owner: true, send: (line) => { got.push(JSON.parse(String(line)) as Ev); } }, 0);
  return { env, hub, got, send: (cmd: object) => { window.command(JSON.stringify(cmd)); } };
};
const left = (env: Record<string, string>): string[] => (existsSync(openTurnsDir(env)) ? readdirSync(openTurnsDir(env)) : []);
const midTurn = async (state: string, work: string) => {
  const h = started(state, work);
  h.send({ cmd: "prompt", text: "a slow answer please", qid: "q1", mode: "edits" });
  await until(() => h.got.some((e) => e.ev === "text"));
  return h;
};
const sessionOf = (h: { got: Ev[] }): string => h.got.find((e) => e.ev === "session")!.id!;
const takenUp = (h: { got: Ev[] }): Ev[] => h.got.filter((e) => e.ev === "user" && e.text === GO_ON);

describe("a turn that was under way when navvied went away", () => {
  test("is taken up at the next start after a crash, in its own conversation and mode, once", async () => {
    const state = temp(), work = temp(), crashed = temp();
    const first = await midTurn(state, work), id = sessionOf(first);
    cpSync(state, crashed, { recursive: true });
    await endHub(first.hub);
    const noted = (): OpenTurn => JSON.parse(readFileSync(join(openTurnsDir({ XDG_STATE_HOME: crashed }), `agent-${id}.json`), "utf8")) as OpenTurn, before = noted();
    const next = started(crashed, work);
    await until(() => noted().at > before.at);
    expect(noted()).toMatchObject({ mode: "edits", crashes: 1, folder: work });
    await until(() => left(next.env).length === 0);
    next.send({ cmd: "load", id });
    await until(() => next.got.some((e) => e.ev === "loaded" && JSON.stringify(e).includes(GO_ON)));
    await endHub(next.hub);
    const third = started(crashed, work);
    await until(() => third.got.length > 0);
    expect(takenUp(third)).toEqual([]);
    await endHub(third.hub);
  });

  test("is taken up after a clean close too, which does not count as a crash", async () => {
    const state = temp(), work = temp();
    const first = await midTurn(state, work);
    await endHub(first.hub);
    const [file] = left(first.env);
    expect(JSON.parse(readFileSync(join(openTurnsDir(first.env), file!), "utf8"))).toMatchObject({ id: sessionOf(first), folder: work, mode: "edits", crashes: 0, closed: true });
    const next = started(state, work);
    await until(() => left(next.env).length === 0);
    await endHub(next.hub);
  });

  test("a turn that ended or was stopped by the person leaves nothing, and only the engine service keeps notes", async () => {
    const state = temp(), work = temp();
    const h = await midTurn(state, work);
    expect(left(h.env).length).toBe(1);
    h.send({ cmd: "cancel" });
    await until(() => h.got.some((e) => e.ev === "done"));
    expect(left(h.env)).toEqual([]);
    await endHub(h.hub);
    const alone = started(temp(), work, false);
    alone.send({ cmd: "prompt", text: "a slow answer please", qid: "q1" });
    await until(() => alone.got.some((e) => e.ev === "text"));
    expect(left(alone.env)).toEqual([]);
    await endHub(alone.hub);
  });
});

describe("which notes are taken up", () => {
  const turn: OpenTurn = { id: "s1", kind: "agent", origins: [], at: 0, crashes: 0 };
  const never = (error: unknown): void => { throw error; };

  test("a turn that brings the program down three times is left alone", () => {
    const book = new OpenTurns(temp(), () => 1000);
    book.keep(turn);
    expect(book.takeLeft(() => 0, never).map((t) => t.crashes)).toEqual([1]);
    expect(book.takeLeft(() => 0, never).map((t) => t.crashes)).toEqual([2]);
    expect(book.takeLeft(() => 0, never)).toEqual([]);
    expect(book.takeLeft(() => 0, never)).toEqual([]);
  });

  test("work older than a day is left alone, long work that was saved lately is not", () => {
    const day = 24 * 60 * 60 * 1000, book = new OpenTurns(temp(), () => 2 * day);
    book.keep(turn);
    expect(book.takeLeft(() => 1.5 * day, never).length).toBe(1);
    expect(book.takeLeft(() => 0, never)).toEqual([]);
  });

  test("a damaged note is told and holds up no other", () => {
    const dir = temp(), book = new OpenTurns(dir, () => 1000), told: unknown[] = [];
    book.keep({ ...turn, id: "bad", crashes: "x" as unknown as number });
    book.keep(turn);
    expect(book.takeLeft(() => 0, (error) => told.push(error)).map((t) => t.id)).toEqual(["s1"]);
    expect(told.length).toBe(1);
  });
});
