import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { readEngineRecord } from "../src/engine-registry.ts";
import { remove, startMockModel, tempDir } from "./helpers.ts";

const mock = startMockModel();
const dirs: string[] = [];
afterAll(() => { mock.stop(); dirs.forEach(remove); });

const running = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("navvied run that started the engine ends only when that engine's process has left, so its folders can be deleted at once", async () => {
  const state = tempDir(), work = tempDir();
  dirs.push(state, work);
  const env = { ...process.env, HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_GUEST_MODELS: "0", NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" };
  const run = Bun.spawn([process.execPath, join(import.meta.dir, "..", "src", "main.ts"), "run", "--cwd", work, "say hi"], { env, stdout: "ignore", stderr: "ignore" });
  expect(await run.exited).toBe(0);
  const record = readEngineRecord(env)!;
  expect(record.pid).not.toBe(run.pid);
  expect(running(record.pid)).toBe(false);
}, 60_000);
