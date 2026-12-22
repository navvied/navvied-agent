import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHub, type Attached } from "../src/commands/hub.ts";
import { endHub, fakeIO, remove, startMockModel, tempDir, until } from "./helpers.ts";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(() => { mock.stop(); dirs.forEach(remove); });

type Ev = { ev: string; id?: string; bg?: string; seq?: number; items?: { id: string; state?: string; unread?: boolean }[]; msg?: string; text?: string; qid?: string };

function openHub(room = 8) {
  const state = tempDir(), work = tempDir();
  dirs.push(state, work);
  const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" };
  const hub = createHub({ json: false, yes: false, thinking: false, cwd: work } as never, fakeIO({ env }).io, { watch: false, room });
  const look = (since = 0, open?: string) => {
    const got: Ev[] = [];
    const attached: Attached = hub.attach({ send: (line) => { got.push(JSON.parse(String(line))); } }, since, undefined, open);
    return {
      got,
      send: (cmd: object): void => attached.command(JSON.stringify(cmd)),
      leave: (): void => attached.detach(),
      front: (ev: string) => got.filter((e) => e.ev === ev && e.bg === undefined),
      aside: (ev: string) => got.filter((e) => e.ev === ev && e.bg !== undefined),
      open: (): string | undefined => got.filter((e) => (e.ev === "session" || e.ev === "loaded") && e.bg === undefined).at(-1)?.id,
      background: () => got.filter((e) => e.ev === "background").at(-1)?.items ?? [],
    };
  };
  return { hub, look, end: () => endHub(hub) };
}

describe("each window looks at a conversation of its own", () => {
  test("a new conversation in one window leaves the other window where it is", async () => {
    const h = openHub();
    const laptop = h.look(), phone = h.look();
    laptop.send({ cmd: "prompt", text: "slow on the laptop", qid: "q1" });
    await until(() => laptop.front("text").length > 0);
    const first = laptop.open()!;
    phone.send({ cmd: "new" });
    await until(() => phone.open() !== first);
    expect(laptop.open()).toBe(first);
    expect(phone.background()).toEqual([{ id: first, state: "working" }]);
    expect(laptop.background()).toEqual([]);
    await until(() => laptop.front("done").length === 1, 30_000);
    expect(phone.front("done")).toEqual([]);
    expect(phone.aside("done").map((e) => e.bg)).toEqual([first]);
    await h.end();
  });

  test("both windows work at once, each on its own conversation", async () => {
    const h = openHub();
    const laptop = h.look(), phone = h.look();
    phone.send({ cmd: "new" });
    await until(() => phone.open() !== laptop.open());
    laptop.send({ cmd: "prompt", text: "slow on the laptop", qid: "q1" });
    phone.send({ cmd: "prompt", text: "slow on the phone", qid: "q2" });
    await until(() => laptop.front("done").length === 1 && phone.front("done").length === 1, 30_000);
    expect(laptop.front("taken").map((e) => e.qid)).toEqual(["q1"]);
    expect(phone.front("taken").map((e) => e.qid)).toEqual(["q2"]);
    await h.end();
  });

  test("two windows on one conversation see the same", async () => {
    const h = openHub();
    const laptop = h.look(), phone = h.look();
    laptop.send({ cmd: "prompt", text: "hello", qid: "q1" });
    await until(() => laptop.front("done").length === 1 && phone.front("done").length === 1);
    expect(phone.front("text")).toEqual(laptop.front("text"));
    await h.end();
  });

  test("a window that opens a conversation another window is on is shown it from the start, and both follow it", async () => {
    const h = openHub();
    const laptop = h.look(), phone = h.look();
    phone.send({ cmd: "new" });
    await until(() => phone.open() !== laptop.open());
    laptop.send({ cmd: "prompt", text: "slow and shared", qid: "q1" });
    await until(() => laptop.front("text").length > 0);
    const before = laptop.got.length, shared = laptop.open()!;
    phone.send({ cmd: "load", id: shared });
    await until(() => phone.front("taken").length === 1);
    expect(phone.open()).toBe(shared);
    await until(() => laptop.front("done").length === 1 && phone.front("done").length === 1, 30_000);
    expect(laptop.got.slice(before).some((e) => e.ev === "loaded")).toBe(false);
    await h.end();
  });

  test("a refusal is told to the window that asked", async () => {
    const h = openHub();
    const laptop = h.look(), phone = h.look();
    phone.send({ cmd: "new" });
    await until(() => phone.open() !== laptop.open());
    phone.send({ cmd: "rename", id: "not/an id", title: "x" });
    await until(() => phone.front("error").length === 1);
    expect(laptop.got.some((e) => e.ev === "error")).toBe(false);
    await h.end();
  });

  test("a window that comes back to its conversation gets what it missed of that one only", async () => {
    const h = openHub();
    const laptop = h.look(), phone = h.look();
    laptop.send({ cmd: "prompt", text: "slow while away", qid: "q1" });
    await until(() => laptop.front("text").length > 0);
    const mine = laptop.open()!, last = Math.max(...laptop.got.map((e) => e.seq ?? 0));
    laptop.leave();
    phone.send({ cmd: "new" });
    await until(() => phone.open() !== mine);
    const back = h.look(last, mine);
    await until(() => back.front("done").length === 1, 30_000);
    expect(back.got.filter((e) => e.ev === "session" || e.ev === "loaded")).toEqual([]);
    expect(back.front("text").every((e) => e.seq! > last)).toBe(true);
    await h.end();
  });

  test("a window that comes back after its conversation was let go is shown it again", async () => {
    const h = openHub();
    const laptop = h.look(), phone = h.look();
    laptop.send({ cmd: "prompt", text: "hello", qid: "q1" });
    await until(() => laptop.front("done").length === 1);
    const mine = laptop.open()!;
    phone.send({ cmd: "new" });
    await until(() => phone.open() !== mine);
    laptop.leave();
    const back = h.look(0, mine);
    await until(() => back.open() === mine);
    expect(phone.open()).not.toBe(mine);
    await h.end();
  });

  test("a conversation that ends with no window on it is unread", async () => {
    const h = openHub();
    const laptop = h.look();
    laptop.send({ cmd: "prompt", text: "slow alone", qid: "q1" });
    await until(() => laptop.front("taken").length === 1);
    const first = laptop.open()!;
    laptop.send({ cmd: "new" });
    await until(() => laptop.aside("done").length === 1, 30_000);
    await until(() => laptop.got.filter((e) => e.ev === "sessions").at(-1)?.items?.find((s) => s.id === first)?.unread === true);
    await h.end();
  });
});
