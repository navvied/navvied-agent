import { afterAll, describe, expect, test } from "bun:test";
import { bunSpawnSync } from "@navvied/engine";
import { PROTOCOL_VERSION } from "@navvied/protocol";
import { realpathSync } from "node:fs";
import { engineLockDir } from "../src/config.ts";
import { holdTheEngine, writeEngineRecord } from "../src/engine-registry.ts";
import { VERSION } from "../src/help.ts";
import { PROBE_WAIT_MS, reachEngine } from "../src/reach-engine.ts";
import { remove, tempDir } from "./helpers.ts";

const BUSY_FOR_MS = PROBE_WAIT_MS * 2;
const dirs: string[] = [];
afterAll(() => dirs.forEach(remove));

function ownState() {
  const state = tempDir();
  dirs.push(state);
  return { ...process.env, HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state };
}

describe("a second start while an engine already holds this computer", () => {
  test("an engine too busy to answer within one look, whose lock the engine started beside it finds held, is reached instead of waited out", async () => {
    const env = ownState();
    const lock = holdTheEngine(env)!;
    const busy = Bun.serve({
      port: 0,
      fetch: (req) => new Promise<Response>((answer) => {
        const working = setTimeout(() => answer(Response.json({})), BUSY_FOR_MS);
        req.signal.addEventListener("abort", () => clearTimeout(working));
      }),
    });
    writeEngineRecord(env, { pid: process.pid, port: busy.port!, token: "t", version: VERSION, protocol: PROTOCOL_VERSION });
    const record = await reachEngine(env, { waitMs: 12_000 });
    expect(record.port).toBe(busy.port!);
    busy.stop(true);
    lock.release();
  }, 20_000);

  test.skipIf(process.platform !== "linux")("a program the engine starts does not hold the engine's lock open", () => {
    const env = ownState();
    const lock = holdTheEngine(env)!;
    const child = bunSpawnSync(["sh", "-c", "ls -l /proc/$$/fd"], { stdout: "pipe" });
    expect(String(child.stdout)).not.toContain(realpathSync(engineLockDir(env)));
    lock.release();
  });
});
