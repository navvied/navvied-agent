import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { dirname, join } from "node:path";
import type { Stamped } from "@navvied/protocol";
import { enginePath } from "../src/config.ts";
import { viewEngine } from "../src/engine-view.ts";
import { reachEngine } from "../src/reach-engine.ts";
import { remove, startMockModel, tempDir, until } from "./helpers.ts";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
const started: number[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(() => {
  for (const pid of started) { try { process.kill(pid, "SIGKILL"); } catch {} }
  mock.stop();
  dirs.forEach(remove);
});

const running = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const PROGRAM = [process.execPath, join(import.meta.dir, "../src/main.ts"), "engine"];

describe("a view on a real engine", () => {
  test("the first event arrives, and the view is told once when the engine stops", async () => {
    const state = tempDir();
    dirs.push(state);
    const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_API_KEY: "k", NAVVIED_WINDOW: "100000" };
    const record = await reachEngine(env, { command: PROGRAM });
    started.push(record.pid);
    expect(dirname(enginePath(env))).toBe(join(state, "navvied"));
    const heard: Stamped[] = [];
    let lost = 0;
    const view = await viewEngine({ port: record.port, token: record.token }, { event: (e) => { heard.push(e); }, lost: () => { lost++; }, fresh: () => undefined });
    expect(view.connected()).toBe(true);
    view.send({ cmd: "sessions" }, () => undefined);
    await until(() => heard.length > 0);
    process.kill(record.pid, "SIGTERM");
    await until(() => !running(record.pid));
    await until(() => lost > 0);
    expect(lost).toBe(1);
    expect(view.connected()).toBe(false);
    view.close();
  }, 90_000);
});
