import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { readEngineRecord } from "../src/engine-registry.ts";
import { engineAnswers } from "../src/reach-engine.ts";
import { remove, startMockModel, tempDir } from "./helpers.ts";

const mock = startMockModel();
const dirs: string[] = [];
afterAll(() => { mock.stop(); dirs.forEach(remove); });

test("the engine a program started keeps running after that program has ended, and stops when asked", async () => {
  const state = tempDir();
  dirs.push(state);
  const env = { ...process.env, HOME: state, USERPROFILE: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_GUEST_MODELS: "0", NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" };
  const main = join(import.meta.dir, "..", "src", "main.ts");
  const started = Bun.spawn([process.execPath, main, "engine", "reach"], { env, stdout: "ignore", stderr: "pipe" });
  expect(await started.exited, await new Response(started.stderr).text()).toBe(0);
  const record = readEngineRecord(env)!;
  const log = (): string => { try { return require("node:fs").readFileSync(join(state, "navvied", "engine.log"), "utf8"); } catch { return "(no engine log)"; } };
  expect(await engineAnswers(record), log()).toBe(true);
  const stop = Bun.spawn([process.execPath, main, "engine", "stop"], { env, stdout: "ignore", stderr: "ignore" });
  expect(await stop.exited).toBe(0);
  expect(await engineAnswers(record)).toBe(false);
}, 60_000);
