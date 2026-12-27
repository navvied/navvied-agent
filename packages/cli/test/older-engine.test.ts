import { afterAll, describe, expect, test } from "bun:test";
import { readEngineRecord, writeEngineRecord } from "../src/engine-registry.ts";
import { OLDER_ENGINE_BUSY, OLDER_ENGINES_STOP_WAIT_S, engineAnswers, reachEngine, stopWaitFor } from "../src/reach-engine.ts";
import { askToStop } from "../src/stop-engine.ts";
import { isOlder } from "../src/version-order.ts";
import { MOST_STOP_WAIT_S, PROTOCOL_VERSION } from "@navvied/protocol";
import { fakeIO, remove, startMockModel, stopEngines, tempDir, until } from "./helpers.ts";

const mock = startMockModel();
const dirs: string[] = [];
afterAll(async () => { await stopEngines(); mock.stop(); dirs.forEach(remove); });

async function runningOlder() {
  const state = tempDir();
  dirs.push(state);
  const env = { ...process.env, HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_GUEST_MODELS: "0", NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" };
  const at = await fakeIO({ env }).io.reach!();
  writeEngineRecord(env, { ...readEngineRecord(env)!, version: "0.0.1" });
  return { env, at };
}

describe("an engine of the version before", () => {
  test("an engine from before the week-long wait is asked to wait no longer than it accepts", () => {
    expect([stopWaitFor("0.4.3"), stopWaitFor("0.4.4"), stopWaitFor("0.4.5"), stopWaitFor("0.4.6")]).toEqual([OLDER_ENGINES_STOP_WAIT_S, OLDER_ENGINES_STOP_WAIT_S, MOST_STOP_WAIT_S, MOST_STOP_WAIT_S]);
  });

  test("a stop request the engine refuses is said to be refused, not taken for silence", async () => {
    const { at } = await runningOlder();
    const record = { ...at, version: "0.0.1", protocol: PROTOCOL_VERSION, pid: at.pid ?? 0 };
    expect(await askToStop(record, { whenIdle: true, waitSeconds: MOST_STOP_WAIT_S + 1, listenMs: 5_000 })).toBe("refused");
  });

  test("versions are compared by their numbers", () => {
    expect([isOlder("0.4.1", "0.4.2"), isOlder("0.9.0", "0.10.0"), isOlder("0.4.2", "0.4.2"), isOlder("0.5.0", "0.4.9"), isOlder("1.0", "1.0.1")]).toEqual([true, true, false, false, true]);
  });

  test("that is at work is used as it is, and gives way to the newer one once its work is done", async () => {
    const { env, at } = await runningOlder();
    const socket = new WebSocket(`ws://127.0.0.1:${at.port}/ws`, [`navvied-key.${at.token}`]);
    let working = false, finished = false;
    socket.onmessage = (m) => { const line = String(m.data); if (line.includes('"ev":"taken"')) working = true; if (line.includes('"ev":"done"')) finished = true; };
    socket.onopen = () => { socket.send(JSON.stringify({ cmd: "prompt", text: "held for the newer one", qid: "q", mode: "auto" })); };
    await until(() => working);
    expect((await reachEngine(env)).port).toBe(at.port);
    mock.release();
    await until(() => finished, 20_000);
    let answers = true;
    for (const end = Date.now() + 20_000; answers && Date.now() < end;) answers = await engineAnswers(readEngineRecord(env)!);
    expect(answers).toBe(false);
    socket.close();
  }, 60_000);
});

describe("an engine of the version before that does not answer the request to stop", () => {
  test("is used as it is: no second engine is started beside it", async () => {
    const state = tempDir();
    dirs.push(state);
    const env = { ...process.env, HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state };
    const silent = Bun.serve({
      port: 0,
      fetch: (req, server) => (server.upgrade(req) ? undefined : new Response("{}")),
      websocket: { open: (ws) => { ws.close(); }, message: () => {} },
    });
    writeEngineRecord(env, { pid: process.pid, port: silent.port!, token: "t", version: "0.0.1", protocol: PROTOCOL_VERSION });
    expect((await reachEngine(env)).port).toBe(silent.port!);
    expect(readEngineRecord(env)!.port).toBe(silent.port!);
    silent.stop(true);
  });

  test("that speaks another protocol is never used, and the person is told", async () => {
    const state = tempDir();
    dirs.push(state);
    const env = { ...process.env, HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state };
    const silent = Bun.serve({
      port: 0,
      fetch: (req, server) => (server.upgrade(req) ? undefined : new Response("{}")),
      websocket: { open: (ws) => { ws.close(); }, message: () => {} },
    });
    writeEngineRecord(env, { pid: process.pid, port: silent.port!, token: "t", version: "0.0.1", protocol: PROTOCOL_VERSION - 1 });
    await expect(reachEngine(env)).rejects.toThrow(OLDER_ENGINE_BUSY);
    silent.stop(true);
  });
});
