import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { MOST_STOP_WAIT_S } from "@navvied/protocol";
import { statSync } from "node:fs";
import { dirname, join } from "node:path";
import { engineCommand, startEngine } from "../src/commands/engine.ts";
import { engineLockDir, enginePath } from "../src/config.ts";
import { holdTheEngine, readEngineRecord } from "../src/engine-registry.ts";
import { createHub } from "../src/commands/hub.ts";
import { parseArgs } from "../src/args.ts";
import { ALREADY_RUNNING_EXIT, engineAnswers, reachEngine } from "../src/reach-engine.ts";
import { fakeIO, remove, startMockModel, tempDir, until } from "./helpers.ts";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
const started: number[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(() => {
  for (const pid of started) { try { process.kill(pid, "SIGKILL"); } catch (error) { expect((error as { code?: string }).code).toBe("ESRCH"); } }
  mock.stop();
  dirs.forEach(remove);
});

const OPTIONS = { json: false, yes: false, thinking: false } as never;
const PROGRAM = [process.execPath, join(import.meta.dir, "../src/main.ts"), "engine"];

function place(): Record<string, string> {
  const state = tempDir();
  dirs.push(state);
  return { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_API_KEY: "k", NAVVIED_WINDOW: "100000" };
}

const running = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

describe("one engine for a person's computer", () => {
  test("a second engine is refused while one runs, however it is asked for", async () => {
    const env = place();
    const first = await startEngine(OPTIONS, fakeIO({ env }).io);
    if (!first.ok) throw new Error(first.error);
    try {
      const again = await startEngine(OPTIONS, fakeIO({ env }).io);
      expect(again).toMatchObject({ ok: false, code: ALREADY_RUNNING_EXIT });
      const forced = fakeIO({ env });
      expect(await engineCommand(undefined, { ...(OPTIONS as object), port: 0 } as never, forced.io, Promise.resolve())).toBe(ALREADY_RUNNING_EXIT);
      expect(forced.err()).toContain("already running");
      expect(Bun.spawnSync(PROGRAM, { env: { ...process.env, ...env } }).exitCode).toBe(ALREADY_RUNNING_EXIT);
    } finally { await first.stop(); }
    const after = await startEngine(OPTIONS, fakeIO({ env }).io);
    if (!after.ok) throw new Error(after.error);
    expect(after.server.port).toBe(first.server.port);
    await after.stop();
  }, 30_000);

  test("every request on its port needs the key, which only this user can read", async () => {
    const env = place();
    const engine = await startEngine(OPTIONS, fakeIO({ env }).io);
    if (!engine.ok) throw new Error(engine.error);
    try {
      const record = readEngineRecord(env)!;
      expect(record).toMatchObject({ pid: process.pid, port: engine.server.port, token: engine.server.token });
      if (process.platform !== "win32") expect([statSync(enginePath(env)).mode & 0o777, statSync(dirname(enginePath(env))).mode & 0o077, statSync(engineLockDir(env)).mode & 0o077]).toEqual([0o600, 0, 0]);
      const base = `http://127.0.0.1:${record.port}`;
      for (const path of ["/", "/main.js", "/styles.css", "/sw.js", "/anything/else", "/api/info", "/api/devices", "/api/relay/status", "/api/setup", "/ws", "/?token=wrong-token-wrong-token"]) {
        const answer = await fetch(`${base}${path}`);
        expect([path, answer.status >= 400]).toEqual([path, true]);
        await answer.arrayBuffer();
      }
      for (const path of ["/", "/main.js", "/styles.css"]) expect([path, (await fetch(`${base}${path}`)).status]).toEqual([path, 401]);
      const page = await fetch(`${base}/?token=${record.token}`);
      const cookie = page.headers.get("set-cookie")!;
      expect([page.status, cookie.includes("HttpOnly"), cookie.includes("SameSite=Strict")]).toEqual([200, true, true]);
      const kept = cookie.split(";")[0]!;
      expect((await fetch(`${base}/main.js`, { headers: { cookie: kept } })).status).toBe(200);
      expect((await fetch(`${base}/api/info`, { headers: { cookie: kept } })).status).toBe(401);
      expect((await fetch(`${base}/main.js`, { headers: { cookie: `${kept}x` } })).status).toBe(401);
    } finally { await engine.stop(); }
  }, 30_000);

  test("a view with none running starts one, two at once get the same one, and after it is killed the next view starts another", async () => {
    const env = place();
    const [a, b] = await Promise.all([reachEngine(env, { command: PROGRAM }), reachEngine(env, { command: PROGRAM })]);
    started.push(a.pid, b.pid);
    expect(b).toEqual(a);
    expect(a.pid).not.toBe(process.pid);
    expect(await reachEngine(env, { command: PROGRAM })).toEqual(a);
    process.kill(a.pid, "SIGKILL");
    await until(() => !running(a.pid));
    expect(await engineAnswers(a)).toBe(false);
    const next = await reachEngine(env, { command: PROGRAM });
    started.push(next.pid);
    expect([next.pid === a.pid, next.port, next.token === a.token]).toEqual([false, a.port, false]);
    process.kill(next.pid, "SIGTERM");
    await until(() => !running(next.pid));
  }, 90_000);

  test("a program that cannot start is said, not waited for", async () => {
    await expect(reachEngine(place(), { command: [process.execPath, "-e", "process.exit(3)"], waitMs: 15_000 })).rejects.toThrow("exit 3");
  });

  test("reach says where it listens and where the registry is", async () => {
    const env = place();
    const reached = await reachEngine(env, { command: PROGRAM });
    started.push(reached.pid);
    const saying = fakeIO({ env });
    const code = await engineCommand("reach", OPTIONS, saying.io, Promise.resolve());
    expect(code).toBe(0);
    const line = saying.out().split("\n").find((l) => l.startsWith("navvied-ready"));
    expect(line).toBeDefined();
    const said = JSON.parse(line!.slice("navvied-ready ".length)) as { port: number; registry: string };
    expect([said.port, said.registry]).toEqual([reached.port, enginePath(env)]);
    expect(said.registry.startsWith(env.HOME!)).toBe(true);
    process.kill(reached.pid, "SIGTERM");
    await until(() => !running(reached.pid));
  }, 90_000);

  test("autostart on and off are passed on, and a refusal is said", async () => {
    const env = place();
    const calls: string[] = [];
    const fake = (answer: { ok: true } | { ok: false; error: string }) => ({
      on: () => { calls.push("on"); return answer; },
      off: () => { calls.push("off"); return answer; },
      isOn: () => false,
    });
    const ok = fakeIO({ env });
    const onCode = await engineCommand("autostart on", OPTIONS, ok.io, Promise.resolve(), () => fake({ ok: true }));
    const offCode = await engineCommand("autostart off", OPTIONS, ok.io, Promise.resolve(), () => fake({ ok: true }));
    expect([onCode, offCode]).toEqual([0, 0]);
    expect(calls).toEqual(["on", "off"]);
    expect(ok.out()).toBe("navvied's engine starts when you sign in.\nnavvied's engine no longer starts when you sign in.\n");
    const refused = fakeIO({ env });
    const failedCode = await engineCommand("autostart on", OPTIONS, refused.io, Promise.resolve(), () => fake({ ok: false, error: "no" }));
    expect(failedCode).toBe(1);
    expect(refused.err()).toContain("no");
    const unknown = await engineCommand("autostart now", OPTIONS, fakeIO({ env }).io, Promise.resolve());
    expect(unknown).toBe(2);
  }, 30_000);
});

describe("the engine is asked to stop", () => {
  const stop = async (env: Record<string, string>, ...words: string[]) => {
    const asked = parseArgs(["engine", "stop", ...words]);
    if (!asked.ok) throw new Error(asked.error);
    const said = fakeIO({ env });
    const code = await engineCommand(asked.prompt, asked.options, said.io, Promise.resolve());
    return { code, out: said.out(), err: said.err() };
  };
  const ask = (record: { port: number; token: string }, text: string) => {
    const heard: string[] = [];
    const socket = new WebSocket(`ws://127.0.0.1:${record.port}/ws`, [`navvied-key.${record.token}`]);
    socket.addEventListener("message", (message) => { heard.push(String(message.data)); });
    socket.addEventListener("open", () => socket.send(JSON.stringify({ cmd: "prompt", text })));
    return { heard, close: () => socket.close() };
  };
  const free = (env: Record<string, string>): boolean => { const place = holdTheEngine(env); place?.release(); return place !== undefined; };

  test("with none running it says so and starts none", async () => {
    const env = place();
    expect(await stop(env)).toMatchObject({ code: 0, out: 'navvied-stopped {"was":"none"}\n' });
    expect(readEngineRecord(env)).toBeUndefined();
  });

  test("an idle one stops, and its place is free when the command ends", async () => {
    const env = place();
    const engine = await reachEngine(env, { command: PROGRAM });
    started.push(engine.pid);
    expect(await stop(env, "--when-idle")).toMatchObject({ code: 0, out: 'navvied-stopped {"was":"running"}\n' });
    expect(free(env)).toBe(true);
  }, 60_000);

  test("one at work goes on when only an idle one may stop, and stops after its work when it may finish first", async () => {
    const env = place();
    const engine = await reachEngine(env, { command: PROGRAM });
    started.push(engine.pid);
    const window = ask(engine, "a held question");
    await until(() => mock.streaming() > 0);
    expect(await stop(env, "--when-idle")).toEqual({ code: 74, out: "", err: "navvied is still working.\n" });
    expect(await engineAnswers(engine)).toBe(true);
    const finishing = stop(env, "--when-idle", "--wait", "40");
    const refused = await stop(env, "--when-idle", "--wait", "1");
    expect(refused.code).toBe(74);
    mock.release();
    expect((await finishing).code).toBe(0);
    await until(() => window.heard.some((line) => line.includes('"ev":"done"')));
    expect(free(env)).toBe(true);
    window.close();
  }, 90_000);

  test("a window that is not this computer's own cannot stop it", async () => {
    let stopped = 0;
    const hub = createHub({ ...(OPTIONS as object), cwd: tempDir() } as never, fakeIO({ env: place() }).io, { watch: false, stop: () => { stopped++; } });
    const said: string[] = [];
    const other = hub.attach({ send: (line) => { said.push(line); } }, 0);
    other.command(JSON.stringify({ cmd: "engine.stop" }));
    expect(said.some((line) => line.includes("only on its own computer"))).toBe(true);
    hub.attach({ owner: true, send: () => undefined }, 0).command(JSON.stringify({ cmd: "engine.stop" }));
    await Promise.resolve();
    expect(stopped).toBe(1);
    await hub.stop();
  });

  test("every command of the engine reaches it from the command line", () => {
    for (const words of ["reach", "stop", "autostart on", "autostart off"]) {
      const asked = parseArgs(["engine", ...words.split(" ")]);
      expect(asked.ok && [asked.command, asked.prompt]).toEqual(["engine", words]);
    }
  });

  test("a wait that is no whole number, or too long, is refused", () => {
    for (const wait of ["x", "1.5", String(MOST_STOP_WAIT_S + 1)]) expect(parseArgs(["engine", "stop", "--wait", wait]).ok).toBe(false);
  });
});
