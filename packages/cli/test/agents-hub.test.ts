import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { EngineEvent } from "@navvied/protocol";
import { configPath } from "../src/config.ts";
import { createHub } from "../src/commands/hub.ts";
import { endHub, fakeIO, remove, startMockModel, tempDir, until } from "./helpers.ts";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(() => { mock.stop(); dirs.forEach(remove); });

type Ev = EngineEvent & { [k: string]: any };

function open() {
  const state = tempDir(), work = tempDir();
  dirs.push(state, work);
  const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" };
  mkdirSync(dirname(configPath(env)), { recursive: true });
  writeFileSync(configPath(env), JSON.stringify({ models: {} }), { mode: 0o600 });
  const hub = createHub({ json: false, yes: false, thinking: false, cwd: work } as never, fakeIO({ env }).io, { watch: false });
  const got: Ev[] = [];
  hub.attach({ owner: true, send: (line) => { got.push(JSON.parse(String(line))); } }, 0);
  const send = (cmd: object): void => { hub.command(JSON.stringify(cmd), (line) => { got.push(JSON.parse(line)); }); };
  const last = (ev: string): Ev | undefined => [...got].reverse().find((e) => e.ev === ev);
  return { env, work, hub, got, send, last, agentsDir: join(dirname(configPath(env)), "agents") };
}

describe("named agents in the hub", () => {
  test("an agent saved from a page is a file, wakes into its own conversation with its soul, answers a message back to the person, and stops", async () => {
    const h = open();
    h.send({ cmd: "agent.save", name: "Rio", soul: "You are Rio, a careful reviewer.", team: "web", leader: true, folder: h.work });
    await until(() => h.last("agents")?.items?.length === 1);
    const rio = h.last("agents")!.items[0];
    expect(rio).toMatchObject({ name: "Rio", team: "web", leader: true, on: false });
    expect(readFileSync(join(h.agentsDir, rio.id, "AGENT.md"), "utf8")).toContain("You are Rio, a careful reviewer.");
    const before = mock.requests.length;
    h.send({ cmd: "agent.wake", id: rio.id });
    await until(() => h.last("agents")?.items?.[0]?.on === true);
    h.send({ cmd: "agent.message", to: "Rio", text: "status please" });
    await until(() => h.got.some((e) => e.ev === "notice" && e.msg === "Rio answered: all done here"));
    const asked = mock.requests.slice(before).find((r) => JSON.stringify(r.body.messages).includes("Message from you: status please"));
    expect(String(asked.body.messages[0].content)).toContain("# Who you are\nYou are Rio, a careful reviewer.");
    h.send({ cmd: "agent.stop", id: rio.id });
    await until(() => h.last("agents")?.items?.[0]?.on === false);
    await endHub(h.hub);
  }, 60_000);

  test("the person's own conversation is offered the Agents tool", async () => {
    const h = open();
    h.send({ cmd: "agent.save", name: "Mia", soul: "You are Mia." });
    await until(() => h.last("agents")?.items?.length === 1);
    const before = mock.requests.length;
    h.send({ cmd: "prompt", text: "hello", qid: "q1" });
    await until(() => h.got.some((e) => e.ev === "done"));
    const tools = (mock.requests.slice(before)[0]?.body.tools ?? []).map((t: { function: { name: string } }) => t.function.name);
    expect(tools).toContain("Agents");
    await endHub(h.hub);
  }, 60_000);

  test("a command the page sends with a wrong field is refused before anything is written", async () => {
    const h = open();
    h.send({ cmd: "agent.save", name: "Rio", soul: "x", reply: "shout" });
    await until(() => h.got.some((e) => e.ev === "error"));
    expect(existsSync(h.agentsDir) ? readdirSync(h.agentsDir) : []).toEqual([]);
    await endHub(h.hub);
  }, 30_000);
});
