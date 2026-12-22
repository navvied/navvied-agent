import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { EngineEvent } from "@navvied/protocol";
import { join } from "node:path";
import { readEngineRecord } from "../src/engine-registry.ts";
import { viewEngine } from "../src/engine-view.ts";
import { main } from "../src/main.ts";
import { fakeIO, remove, startMockModel, stopEngines, tempDir, until } from "./helpers.ts";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(async () => { await stopEngines(); mock.stop(); dirs.forEach(remove); });

async function besideAnApp() {
  const state = tempDir(), work = tempDir();
  dirs.push(state, work);
  const env = { ...process.env, HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_GUEST_MODELS: "0", NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" };
  const at = await fakeIO({ env }).io.reach!();
  const heard: EngineEvent[] = [];
  const app = await viewEngine(at, { event: (e) => { heard.push(e); }, lost: () => undefined, fresh: () => undefined });
  const f = fakeIO({ env });
  const pipe = main(["serve", "--stdio", "--cwd", work], f.io);
  const said = (): EngineEvent[] => f.out().split("\n").filter(Boolean).map((line) => JSON.parse(line) as EngineEvent);
  await until(() => said().some((e) => e.ev === "synced"));
  return { env, work, at, app, heard, f, pipe, said, type: (cmd: object): void => f.input.push(`${JSON.stringify(cmd)}\n`) };
}

describe("the protocol on standard input beside a running engine", () => {
  test("is a window of that engine: the app is told of its work, and the engine goes on afterwards", async () => {
    const r = await besideAnApp();
    r.type({ cmd: "prompt", text: "hello", qid: "q", mode: "auto" });
    await until(() => r.said().some((e) => e.ev === "done"));
    await until(() => r.heard.some((e) => e.ev === "sessions" && e.items.some((s) => s.title === "hello")));
    r.f.input.end();
    expect(await r.pipe).toBe(0);
    expect(readEngineRecord(r.env)!.port).toBe(r.at.port);
    expect((await fetch(`http://127.0.0.1:${r.at.port}/api/info`, { headers: { authorization: `Bearer ${r.at.token}` } })).status).toBe(200);
    r.app.close();
  });

  test("a line that is no command is answered by the engine, and an interrupt cancels only its own work", async () => {
    const r = await besideAnApp();
    r.type({ cmd: "no.such.command" });
    await until(() => r.said().some((e) => e.ev === "error" && e.msg.startsWith("bad command")));
    r.type({ cmd: "prompt", text: "be held please", qid: "q", mode: "auto" });
    await until(() => mock.streaming() > 0);
    r.f.interrupt();
    await until(() => r.said().some((e) => e.ev === "done" && e.stop === "cancelled"));
    r.f.input.end();
    expect(await r.pipe).toBe(0);
    r.app.close();
  });

  test("when the engine is lost it says so and fails", async () => {
    const r = await besideAnApp();
    await stopEngines();
    expect(await r.pipe).toBe(1);
    expect(r.said().at(-1)).toMatchObject({ ev: "error", msg: "navvied's engine stopped before the work was done." });
  });
});

describe("a command that is killed", () => {
  test("takes its work with it: the model is not left answering nobody", async () => {
    const r = await besideAnApp();
    const run = Bun.spawn([process.execPath, join(import.meta.dir, "../src/main.ts"), "run", "be held please", "--cwd", r.work], { env: r.env, stdout: "ignore", stderr: "ignore" });
    await until(() => mock.streaming() > 0);
    run.kill("SIGKILL");
    await until(() => mock.streaming() === 0);
    r.f.input.end();
    await r.pipe;
    r.app.close();
  });
});
