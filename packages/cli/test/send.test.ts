import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { hook, HOOK_MS, removeTrees } from "../../protocol/test/support/cleanup.ts";
import { main } from "../src/main.ts";
import { fakeIO, startMockModel, stopEngines, tempDir, until } from "./helpers.ts";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(hook("send removes what it made", async () => { await stopEngines(); mock.stop(); await removeTrees(dirs); }), HOOK_MS);

function computer() {
  const state = tempDir(), work = tempDir();
  dirs.push(state, work);
  const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_API_KEY: "k", NAVVIED_WINDOW: "100000" };
  const run = async (argv: string[], piped?: string) => {
    const f = fakeIO({ env });
    if (piped !== undefined) { f.input.push(piped); f.input.end(); }
    return { code: await main(argv, f.io), out: f.out(), err: f.err() };
  };
  const started = (task: string) => run(["run", "--json", "--mode", "auto", "--cwd", work, task]);
  const sessionOf = (out: string): string => out.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { ev: string; id: string }).find((e) => e.ev === "session")!.id;
  return { run, started, sessionOf, work };
}
const heard = (text: string): number => mock.requests.filter((r) => JSON.stringify(r.body).includes(text)).length;

describe("a message from the command line", () => {
  test("a conversation that is closed takes it and starts, with what was said before", async () => {
    const c = computer(), id = c.sessionOf((await c.started("remember the blue door")).out);
    const sent = await c.run(["send", "--session", id, "what about the door"]);
    expect(sent).toEqual({ code: 0, out: "Sent. The agent is working on it.\n", err: "" });
    await until(() => heard("what about the door") > 0);
    expect(mock.requests.some((r) => /blue door[\s\S]*what about the door/.test(JSON.stringify(r.body)))).toBe(true);
  });

  test("one that is at work reads it at its next step, once", async () => {
    const c = computer(), id = c.sessionOf((await c.started("hello")).out);
    expect((await c.run(["send", "--session", id, "--mode", "auto", "run the command: sleep 2"])).code).toBe(0);
    const sent = await c.run(["send", "--session", id], "piped in while busy\n");
    expect(sent.out).toBe("Sent. The agent reads it at its next step.\n");
    await until(() => heard("piped in while busy") > 0);
    expect(mock.requests.every((r) => JSON.stringify(r.body).split("piped in while busy").length <= 2)).toBe(true);
  });

  test("a conversation that is not here is said, and nothing is sent", async () => {
    const c = computer(), sent = await c.run(["send", "--session", "not-here", "lost words"]);
    expect(sent.code).toBe(1);
    expect(sent.err).toStartWith("error: ");
    expect(heard("lost words")).toBe(0);
  });

  test("without a conversation or without words it says how it is used", async () => {
    const c = computer();
    for (const argv of [["send", "hello"], ["send", "--session", "x"]]) expect(await c.run(argv, "")).toMatchObject({ code: 2, err: 'usage: navvied send --session <id> "<message>"\n' });
  });
});
