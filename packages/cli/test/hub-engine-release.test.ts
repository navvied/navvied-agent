import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHub } from "../src/commands/hub.ts";
import { endHub, fakeIO, remove, startMockModel, tempDir, until } from "./helpers.ts";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(() => { mock.stop(); dirs.forEach(remove); });

const SWITCHES = 12;
const ENGINES_ONE_LANE_HOLDS = 2;

const NODE_FIELDS = 4;
const CLASS_FIELD = 2;
const enginesAlive = (): number => {
  Bun.gc(true);
  const snapshot = Bun.generateHeapSnapshot() as unknown as { nodes: number[]; nodeClassNames: string[] };
  const engine = snapshot.nodeClassNames.indexOf("Engine");
  let count = 0;
  for (let i = CLASS_FIELD; i < snapshot.nodes.length; i += NODE_FIELDS) if (snapshot.nodes[i] === engine) count++;
  return engine < 0 ? 0 : count;
};

describe("a conversation the hub leaves lets go of its engine", () => {
  test("starting new conversations again and again keeps one engine alive, not one per conversation", async () => {
    const state = tempDir(), work = tempDir();
    dirs.push(state, work);
    const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" };
    const hub = createHub({ json: false, yes: false, thinking: false, cwd: work } as never, fakeIO({ env }).io, { watch: false });
    const got: { ev: string; id?: string; bg?: string }[] = [];
    const window = hub.attach({ owner: true, send: (line) => { got.push(JSON.parse(String(line))); } }, 0);
    const fresh = async (): Promise<void> => {
      const seen = got.filter((e) => e.ev === "session" && e.bg === undefined).length;
      window.command(JSON.stringify({ cmd: "new" }));
      await until(() => got.filter((e) => e.ev === "session" && e.bg === undefined).length > seen);
      const done = got.filter((e) => e.ev === "done").length;
      window.command(JSON.stringify({ cmd: "prompt", text: "hello", qid: `q${seen}`, mode: "auto" }));
      await until(() => got.filter((e) => e.ev === "done").length > done);
    };
    await fresh();
    const before = enginesAlive();
    expect(before).toBeGreaterThan(0);
    for (let i = 0; i < SWITCHES; i++) await fresh();
    await until(() => enginesAlive() <= before + ENGINES_ONE_LANE_HOLDS);
    expect(enginesAlive()).toBeLessThanOrEqual(before + ENGINES_ONE_LANE_HOLDS);
    await endHub(hub);
  });
});
