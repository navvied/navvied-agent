import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createHub } from "../src/commands/hub.ts";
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
  const window = (client: { owner?: true; leaves?: true } = { owner: true }) => {
    const notices: { kind: string; said: string }[] = [];
    hub.attach({ ...client, send: (line) => { const event = JSON.parse(String(line)) as { ev: string; kind: string; said: string }; if (event.ev === "computer.notice") notices.push({ kind: event.kind, said: event.said }); } }, 0);
    return notices;
  };
  return { hub, window };
};

describe("what this computer has to tell its person", () => {
  test("reaches only this computer's own windows, never a device through the relay, even one of the account, nor a website", () => {
    const { hub, window } = rig();
    const here = window(), account = window({ owner: true, leaves: true }), paired = window({ leaves: true }), website = window({});
    hub.notify("warning", "something to know");
    expect(here).toEqual([{ kind: "warning", said: "something to know" }]);
    for (const other of [account, paired, website]) expect(other).toEqual([]);
  });

  test("a failed join is also told to a window that opens later, until a join works; the others are told once", () => {
    const { hub, window } = rig();
    hub.notify("join-failed", "could not join");
    hub.notify("replaced", "replaced");
    expect(window()).toEqual([{ kind: "join-failed", said: "could not join" }]);
    hub.noticeOver("join-failed");
    expect(window()).toEqual([]);
  });
});
