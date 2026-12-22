import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHub } from "../src/commands/hub.ts";
import { endHub, fakeIO, remove, startMockModel, tempDir, until } from "./helpers.ts";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(() => { mock.stop(); dirs.forEach(remove); });

type Ev = { ev: string; id?: string; bg?: string; qid?: string; qids?: string[]; place?: number; stop?: string; msg?: string; items?: { id: string; title?: string; state?: string; waiting?: boolean }[] };

function computer() {
  const state = tempDir(), work = tempDir();
  dirs.push(state, work);
  const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" };
  const open = (room: number, atOnce?: number) => {
    const hub = createHub({ json: false, yes: false, thinking: false, cwd: work } as never, fakeIO({ env }).io, { watch: false, room, ...(atOnce ? { atOnce: () => atOnce } : {}) });
    const look = () => {
      const got: Ev[] = [];
      const window = hub.attach({ owner: true, send: (line) => { got.push(JSON.parse(String(line))); } }, 0);
      return {
        got, send: (cmd: object): void => window.command(JSON.stringify(cmd)), leave: () => window.detach(),
        here: (ev: string) => got.filter((e) => e.ev === ev && e.bg === undefined),
        open: () => got.filter((e) => (e.ev === "session" || e.ev === "loaded") && e.bg === undefined).at(-1)!.id!,
        listed: () => got.filter((e) => e.ev === "sessions").at(-1)?.items ?? [],
        background: () => got.filter((e) => e.ev === "background").at(-1)?.items ?? [],
      };
    };
    return { hub, look, end: () => endHub(hub), stop: () => hub.stop() };
  };
  return { open };
}

const letOneGo = async (): Promise<void> => { await until(() => mock.streaming() > 0); mock.release(); };
const held = (qid: string): object => ({ cmd: "prompt", text: `held ${qid}`, qid, mode: "auto" });

async function twoWindows(h: { look(): ReturnType<ReturnType<ReturnType<typeof computer>["open"]>["look"]> }) {
  const a = h.look(), b = h.look();
  b.send({ cmd: "new" });
  await until(() => b.here("session").length > 0 && b.open() !== a.open());
  return { a, b };
}

describe("more work than there is room for", () => {
  test("waits in line, is told its place, is in the list, and starts by itself when another is done", async () => {
    const h = computer().open(1);
    const { a, b } = await twoWindows(h);
    a.send(held("q1"));
    await until(() => a.here("taken").length === 1);
    b.send(held("q2"));
    await until(() => b.here("queued").length === 1);
    expect(b.here("queued")[0]).toMatchObject({ qid: "q2", place: 1 });
    expect(b.got.some((e) => e.ev === "error")).toBe(false);
    await until(() => a.background().some((x) => x.id === b.open() && x.state === "waiting"));
    await until(() => a.listed().some((x) => x.id === b.open() && x.title === "held q2" && x.waiting === true));
    await letOneGo();
    await until(() => b.here("taken").some((e) => e.qid === "q2"));
    await letOneGo();
    await until(() => b.here("done").length === 1);
    await h.end();
  });

  test("first come, first served", async () => {
    const h = computer().open(1);
    const { a, b } = await twoWindows(h);
    const c = h.look();
    c.send({ cmd: "new" });
    await until(() => new Set([a.open(), b.open(), c.open()]).size === 3);
    a.send(held("q1"));
    await until(() => a.here("taken").length === 1);
    c.send(held("q3"));
    await until(() => c.here("queued").length === 1);
    b.send(held("q2"));
    await until(() => b.here("queued").length === 1);
    expect(b.here("queued")[0]!.place).toBe(2);
    await letOneGo();
    await until(() => c.here("taken").length === 1);
    expect(b.here("taken")).toEqual([]);
    await letOneGo();
    await until(() => b.here("taken").length === 1);
    await letOneGo();
    await until(() => b.here("done").length === 1);
    await h.end();
  });

  test("a cancel takes it out of the line", async () => {
    const h = computer().open(1);
    const { a, b } = await twoWindows(h);
    a.send(held("q1"));
    await until(() => a.here("taken").length === 1);
    b.send(held("q2"));
    await until(() => b.here("queued").length === 1);
    b.send({ cmd: "cancel" });
    await until(() => b.here("done").some((e) => e.stop === "cancelled"));
    expect(b.here("dropped")[0]!.qids).toEqual(["q2"]);
    expect(a.here("done")).toEqual([]);
    await letOneGo();
    await until(() => a.here("done").length === 1);
    expect(b.here("taken")).toEqual([]);
    await h.end();
  });

  test("the line is kept: another engine of this computer goes on with it", async () => {
    const pc = computer();
    const h = pc.open(1);
    const { a, b } = await twoWindows(h);
    a.send(held("q1"));
    await until(() => a.here("taken").length === 1);
    b.send({ cmd: "prompt", text: "hello after the restart", qid: "q2", mode: "auto" });
    await until(() => b.here("queued").length === 1);
    const waiting = b.open();
    a.leave();
    b.leave();
    await h.stop();
    const again = pc.open(1), w = again.look();
    w.send({ cmd: "load", id: waiting });
    await until(() => w.here("done").length > 0, 25_000);
    w.send({ cmd: "sessions" });
    await until(() => w.listed().some((x) => x.id === waiting && x.title === "hello after the restart" && !x.waiting));
    await again.end();
  });

  test("a model on this computer answers one conversation at a time, whatever the memory", async () => {
    const h = computer().open(8, 1);
    const { a, b } = await twoWindows(h);
    a.send(held("q1"));
    await until(() => a.here("taken").length === 1);
    b.send(held("q2"));
    await until(() => b.here("queued").length === 1);
    await letOneGo();
    await until(() => b.here("taken").length === 1);
    await letOneGo();
    await until(() => b.here("done").length === 1);
    await h.end();
  });
});
