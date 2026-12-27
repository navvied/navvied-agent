import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";
import { main } from "../src/main.ts";
import { CUT_REST, CUT_SAID, fakeIO, fakeSystem, startMockModel, stopEngines, tempDir, until } from "./helpers.ts";

const RAW_WORDS = ["ECONNRESET", "socket connection", "verbose", "fetch()", "Bun", "TypeError"];
const CUT_NOTICE = "was cut while it answered. Going on from where it stopped.";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(hook("connection-cut removes what it made", async () => { await stopEngines(); mock.stop(); await removeTrees(dirs); }), HOOK_MS);

describe("a model connection cut in the middle of an answer, on the terminal's screen", () => {
  test("the words already said, then the plain notice, then the rest of the answer, and no network library words anywhere", async () => {
    const state = tempDir(), work = tempDir();
    dirs.push(state, work);
    const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_API_KEY: "k", NAVVIED_WINDOW: "100000" };
    const f = fakeIO({ env, interactive: true, system: fakeSystem() });
    const lives: string[] = [];
    const io = { ...f.io, live: (lines: readonly string[]) => { lives.push(lines.join("\n")); }, choose: async () => undefined, text: async () => undefined };
    const done = main(["chat", "--cwd", work], io);
    const before = mock.requests.length;
    f.input.push("why does it break, cut short\n");
    await until(() => lives.at(-1)?.includes(CUT_SAID.trim()) ?? false);
    expect(f.err()).not.toContain(CUT_NOTICE);
    mock.release();
    await until(() => f.err().includes(CUT_REST));
    f.input.push("/exit\n");
    await done;
    const screen = f.err() + f.out();
    const said = screen.indexOf(CUT_SAID.trim()), notice = screen.indexOf(CUT_NOTICE), rest = screen.indexOf(CUT_REST);
    expect(said).toBeGreaterThanOrEqual(0);
    expect(notice).toBeGreaterThan(said);
    expect(rest).toBeGreaterThan(notice);
    expect(mock.requests.length - before).toBe(2);
    expect(screen).toContain("The connection to mock-model was cut while it answered.");
    for (const raw of RAW_WORDS) expect([screen, ...lives].join("\n")).not.toContain(raw);
  }, 60_000);
});
