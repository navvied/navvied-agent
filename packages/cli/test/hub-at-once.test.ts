import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHub } from "../src/commands/hub.ts";
import { endHub, fakeIO, remove, startMockModel, tempDir, until } from "./helpers.ts";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(() => { mock.stop(); dirs.forEach(remove); });

type Ev = { ev: string; id?: string; bg?: string; qid?: string };

const CONVERSATIONS = 10;

describe("the harness never makes a conversation wait for another", () => {
  test("ten conversations on one model in one folder are all answered at once", async () => {
    const state = tempDir(), work = tempDir();
    dirs.push(state, work);
    const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" };
    const hub = createHub({ json: false, yes: false, thinking: false, cwd: work } as never, fakeIO({ env }).io, { watch: false });
    const windows = Array.from({ length: CONVERSATIONS }, () => {
      const got: Ev[] = [];
      const window = hub.attach({ owner: true, send: (line) => { got.push(JSON.parse(String(line))); } }, 0);
      return { got, send: (cmd: object): void => window.command(JSON.stringify(cmd)) };
    });
    for (const w of windows) w.send({ cmd: "new" });
    await until(() => new Set(windows.map((w) => w.got.filter((e) => e.ev === "session" && e.bg === undefined).at(-1)?.id)).size === CONVERSATIONS);
    windows.forEach((w, i) => w.send({ cmd: "prompt", text: `held ${i}`, qid: `q${i}`, mode: "auto" }));
    await until(() => mock.streaming() === CONVERSATIONS);
    expect(windows.every((w) => w.got.some((e) => e.ev === "taken"))).toBe(true);
    expect(windows.some((w) => w.got.some((e) => e.ev === "queued"))).toBe(false);
    for (let i = 0; i < CONVERSATIONS; i++) mock.release();
    await until(() => windows.every((w) => w.got.some((e) => e.ev === "done" && e.bg === undefined)));
    await endHub(hub);
  });
});

describe("the list of conversations", () => {
  test("every conversation can be listed, a page at a time, newest first", async () => {
    const state = tempDir(), work = tempDir();
    dirs.push(state, work);
    const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" };
    const hub = createHub({ json: false, yes: false, thinking: false, cwd: work } as never, fakeIO({ env }).io, { watch: false });
    const got: (Ev & { items?: { id: string; updated: number }[]; more?: boolean; before?: number })[] = [];
    const window = hub.attach({ owner: true, send: (line) => { got.push(JSON.parse(String(line))); } }, 0);
    const send = (cmd: object): void => window.command(JSON.stringify(cmd));
    const TOTAL = 60;
    for (let i = 0; i < TOTAL; i++) {
      if (i) { const n = got.filter((e) => e.ev === "session").length; send({ cmd: "new" }); await until(() => got.filter((e) => e.ev === "session").length > n); }
      send({ cmd: "prompt", text: `say ${i}`, qid: `p${i}`, mode: "auto" });
      await until(() => { const t = got.findIndex((e) => e.ev === "taken" && e.qid === `p${i}`); return t >= 0 && got.slice(t).some((e) => e.ev === "done" && e.bg === undefined); });
    }
    const seen = new Set<string>();
    let before: number | undefined;
    for (;;) {
      const n = got.length;
      send({ cmd: "sessions", ...(before !== undefined ? { before } : {}) });
      await until(() => got.slice(n).some((e) => e.ev === "sessions"));
      const page = got.slice(n).find((e) => e.ev === "sessions")!;
      for (const s of page.items ?? []) seen.add(s.id);
      if (!page.more) break;
      before = Math.min(...(page.items ?? []).map((s) => s.updated));
    }
    expect(seen.size).toBe(TOTAL);
    await endHub(hub);
  }, 60_000);
});
