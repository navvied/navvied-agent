import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createHub, type LinkPort } from "../src/commands/hub.ts";
import { fakeIO, remove, startMockModel, tempDir } from "./helpers.ts";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
const hubs: { stop(): Promise<void> }[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(async () => { for (const hub of hubs) await hub.stop(); mock.stop(); dirs.forEach(remove); });

const rig = () => {
  const state = tempDir(), work = tempDir();
  dirs.push(state, work);
  const env = { HOME: state, XDG_STATE_HOME: join(state, "state"), XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_API_KEY: "k", NAVVIED_WINDOW: "100000" };
  const hub = createHub({ json: false, yes: false, thinking: false, cwd: work }, fakeIO({ env }).io);
  hubs.push(hub);
  type Event = { ev: string; id?: string; origin?: string; code?: string; msg?: string };
  const window = (client: { owner?: true; leaves?: true } = { owner: true }) => {
    const events: Event[] = [];
    const attached = hub.attach({ ...client, send: (line) => { events.push(JSON.parse(String(line)) as Event); } }, 0);
    return {
      events,
      of(ev: string): Event[] { return events.filter((e) => e.ev === ev); },
      askings(): { id: string }[] { return events.filter((e) => e.ev === "device.asking").map((e) => ({ id: e.id! })); },
      command(text: string): void { attached.command(text); },
    };
  };
  return { hub, window };
};

const asking = async (hub: ReturnType<typeof createHub>, origin = "a device", code = "abc-def"): Promise<{ done: Promise<string>; over: AbortController; id: string }> => {
  const over = new AbortController();
  const done = hub.askAboutDevice({ origin, code }, over.signal);
  await new Promise((r) => setTimeout(r, 5));
  return { done, over, id: "" };
};

describe("a device that asks to come in", () => {
  test("two own windows are asked, one answers always, the promise gives always and both get device.asked", async () => {
    const { hub, window } = rig();
    const first = window(), second = window();
    const over = new AbortController();
    const done = hub.askAboutDevice({ origin: "an iPhone (from another device)", code: "abc-def" }, over.signal);
    await new Promise((r) => setTimeout(r, 5));
    const asking1 = first.of("device.asking"), asking2 = second.of("device.asking");
    expect(asking1).toHaveLength(1);
    expect(asking2).toHaveLength(1);
    expect(asking1[0]!.origin).toBe("an iPhone (from another device)");
    expect(asking1[0]!.code).toBe("abc-def");
    const id = asking1[0]!.id!;
    second.command(JSON.stringify({ cmd: "device.answer", id, choice: "always" }));
    expect(await done).toBe("always");
    expect(first.of("device.asked")).toEqual([{ ev: "device.asked", id }]);
    expect(second.of("device.asked")).toEqual([{ ev: "device.asked", id }]);
    first.command(JSON.stringify({ cmd: "device.answer", id, choice: "no" }));
    expect(first.of("device.asked")).toHaveLength(1);
  });

  test("an own window that attaches while the question waits is asked", async () => {
    const { hub, window } = rig();
    const first = window();
    const over = new AbortController();
    const done = hub.askAboutDevice({ origin: "an iPad", code: "x" }, over.signal);
    await new Promise((r) => setTimeout(r, 5));
    const late = window();
    expect(late.of("device.asking")).toHaveLength(1);
    const id = late.of("device.asking")[0]!.id!;
    late.command(JSON.stringify({ cmd: "device.answer", id, choice: "once" }));
    expect(await done).toBe("once");
    expect(first.of("device.asked")).toHaveLength(1);
    over.abort();
  });

  test("a window without owner is never asked and its device.answer is refused, the question still waits", async () => {
    const { hub, window } = rig();
    const outsider = window({ leaves: true });
    const over = new AbortController();
    const done = hub.askAboutDevice({ origin: "an iPad", code: "x" }, over.signal);
    await new Promise((r) => setTimeout(r, 5));
    expect(outsider.of("device.asking")).toHaveLength(0);
    outsider.command(JSON.stringify({ cmd: "device.answer", id: "whatever", choice: "always" }));
    expect(outsider.of("error").map((e) => e.msg)).toContain("Only navvied itself on this computer can do that, because it would still give access after this device is removed.");
    over.abort();
    expect(await done).toBe("no");
  });

  test("the signal aborts: the answer is no and device.asked is sent", async () => {
    const { hub, window } = rig();
    const own = window();
    const over = new AbortController();
    const done = hub.askAboutDevice({ origin: "an iPad", code: "x" }, over.signal);
    await new Promise((r) => setTimeout(r, 5));
    const id = own.of("device.asking")[0]!.id!;
    over.abort();
    expect(await done).toBe("no");
    expect(own.of("device.asked")).toEqual([{ ev: "device.asked", id }]);
  });

  test("an answer to an id that does not wait is an error for the sender and nothing else", async () => {
    const { hub, window } = rig();
    const own = window(), other = window();
    own.command(JSON.stringify({ cmd: "device.answer", id: "never-waited", choice: "always" }));
    expect(own.of("error").map((e) => e.msg)).toContain("This question is no longer open.");
    expect(other.of("error")).toHaveLength(0);
    expect(other.of("device.asked")).toHaveLength(0);
  });

  test("remote.link is answered to the sender with its link, another own window and a later window do not get it", async () => {
    const state = tempDir(), work = tempDir();
    dirs.push(state, work);
    const env = { HOME: state, XDG_STATE_HOME: join(state, "state"), XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_API_KEY: "k", NAVVIED_WINDOW: "100000" };
    const port: LinkPort = { pair: async () => ({ id: "d1", link: "navvied://link/d1", expiresInSeconds: 300 }) };
    const hub = createHub({ json: false, yes: false, thinking: false, cwd: work }, fakeIO({ env }).io, { linkPort: port });
    hubs.push(hub);
    const events: { ev: string; id?: string; link?: string; expiresInSeconds?: number }[] = [];
    const attached = hub.attach({ owner: true, send: (line) => { events.push(JSON.parse(String(line))); } }, 0);
    attached.command(JSON.stringify({ cmd: "remote.link" }));
    await new Promise((r) => setTimeout(r, 5));
    const links = events.filter((e) => e.ev === "remote.link");
    expect(links).toEqual([{ ev: "remote.link", id: "d1", link: "navvied://link/d1", expiresInSeconds: 300 }]);
    const late = hub.attach({ owner: true, send: () => {} }, 0);
    late.command(JSON.stringify({ cmd: "remote.link" }));
    await new Promise((r) => setTimeout(r, 5));
    expect(events.filter((e) => e.ev === "remote.link")).toHaveLength(1);
  });

  test("an engine with no link port says it makes no links", async () => {
    const { hub, window } = rig();
    const own = window();
    own.command(JSON.stringify({ cmd: "remote.link" }));
    expect(own.of("error").map((e) => e.msg)).toContain("This engine makes no links.");
  });
});
