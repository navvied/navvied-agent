import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Stamped } from "@navvied/protocol";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { configPath } from "../src/config.ts";
import { readEngineRecord } from "../src/engine-registry.ts";
import { viewEngine } from "../src/engine-view.ts";
import { remove, startMockModel, tempDir, until } from "./helpers.ts";

const NAVVIED = [process.execPath, join(import.meta.dir, "../src/main.ts")];

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(() => { mock.stop(); dirs.forEach(remove); });

function computer() {
  const state = tempDir(), work = tempDir();
  dirs.push(state, work);
  const env = { ...process.env, HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_GUEST_MODELS: "0", NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" };
  const terminal = (mark: string) => {
    const program = Bun.spawn([...NAVVIED, "chat", "--cwd", work], { env: { ...env, ONLY_IN_THIS_TERMINAL: mark, ONLY_IN_THIS_TERMINAL_API_KEY: "never-shown" }, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    let shown = "";
    void (async () => { for await (const part of program.stdout.pipeThrough(new TextDecoderStream())) shown += part; })();
    void (async () => { for await (const part of program.stderr.pipeThrough(new TextDecoderStream())) shown += part; })();
    return { type: (line: string): void => { program.stdin.write(`${line}\n`); void program.stdin.flush(); }, shown: () => shown, program };
  };
  const app = async () => {
    const record = readEngineRecord(env)!;
    const heard: Stamped[] = [];
    const view = await viewEngine({ port: record.port, token: record.token }, { event: (e) => { heard.push(e); }, lost: () => undefined, fresh: () => undefined });
    return { heard, view };
  };
  const stop = async (): Promise<void> => { expect(await Bun.spawn([...NAVVIED, "engine", "stop"], { env, stdout: "ignore", stderr: "ignore" }).exited).toBe(0); };
  return { env, terminal, app, stop };
}

describe("the terminal is a window of the computer's one engine", () => {
  test("two terminals and an app share one engine, and the app sees what is typed in the terminal", async () => {
    const pc = computer();
    const first = pc.terminal("one");
    first.type("hello from the first");
    await until(() => first.shown().includes("all done here"));
    const engine = readEngineRecord(pc.env)!;
    expect(engine.pid).not.toBe(first.program.pid);
    const app = await pc.app();
    await until(() => app.heard.some((e) => e.ev === "synced"));
    const second = pc.terminal("two");
    second.type("hello from the second");
    await until(() => second.shown().includes("all done here"));
    const listed = () => app.heard.flatMap((e) => (e.ev === "sessions" ? e.items : [])).find((c) => c.title === "hello from the second");
    await until(() => listed() !== undefined);
    app.view.send({ cmd: "load", id: listed()!.id }, (e) => { app.heard.push(e as Stamped); });
    await until(() => app.heard.some((e) => e.ev === "loaded" && e.id === listed()!.id));
    second.type("typed while the app looks");
    await until(() => app.heard.some((e) => e.ev === "user" && e.text === "typed while the app looks" && !("bg" in e)));
    await until(() => second.shown().split("all done here").length === 3);
    expect(readEngineRecord(pc.env)!.pid).toBe(engine.pid);
    expect(second.shown()).not.toContain("hello from the first");
    app.view.close();
    first.program.kill();
    second.program.kill();
    await pc.stop();
  }, 60_000);

  test("a model chosen in the app for the terminal's conversation is shown in the terminal, and its next message goes to it", async () => {
    const pc = computer();
    const file = configPath(pc.env);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ default: "own", models: { own: { baseUrl: mock.url, model: "mock-model", window: 100000, apiKey: "k" }, other: { baseUrl: mock.url, model: "mock-other", window: 100000, apiKey: "k" } } }));
    const terminal = pc.terminal("one");
    terminal.type("hello from the terminal");
    await until(() => terminal.shown().includes("all done here"));
    const app = await pc.app();
    await until(() => app.heard.some((e) => e.ev === "synced"));
    const listed = () => app.heard.flatMap((e) => (e.ev === "sessions" ? e.items : [])).find((c) => c.title === "hello from the terminal");
    app.view.send({ cmd: "sessions" }, (e) => { app.heard.push(e as Stamped); });
    await until(() => listed() !== undefined);
    app.view.send({ cmd: "load", id: listed()!.id }, (e) => { app.heard.push(e as Stamped); });
    await until(() => app.heard.some((e) => e.ev === "loaded" && e.id === listed()!.id));
    app.view.send({ cmd: "model", id: "other" }, (e) => { app.heard.push(e as Stamped); });
    await until(() => app.heard.some((e) => e.ev === "caps" && e.models?.find((m) => m.current)?.id === "other"));
    await until(() => terminal.shown().includes("Now using mock-other"));
    const asked = mock.requests.length;
    terminal.type("and now");
    await until(() => terminal.shown().split("all done here").length === 3);
    expect(mock.requests.slice(asked).map((r) => r.body.model)).toContain("mock-other");
    app.view.close();
    terminal.program.kill();
    await pc.stop();
  }, 60_000);

  test("a command runs with the environment of the terminal that asked, without its keys", async () => {
    const pc = computer();
    const first = pc.terminal("one");
    first.type("hello");
    await until(() => first.shown().includes("all done here"));
    const second = pc.terminal("two");
    const app = await pc.app();
    second.type("bash mark");
    const output = () => app.heard.flatMap((e) => (e.ev === "tool" && e.status === "done" ? [e.output] : [])).at(-1);
    await until(() => output() !== undefined);
    expect(output()).toContain("mark=two key=.");
    app.view.close();
    first.program.kill();
    second.program.kill();
    await pc.stop();
  }, 60_000);

  test("a task that is due runs in the engine with every terminal closed", async () => {
    const pc = computer();
    const terminal = pc.terminal("one");
    terminal.type("hello");
    await until(() => terminal.shown().includes("all done here"));
    terminal.type("/exit");
    await terminal.program.exited;
    const app = await pc.app();
    app.view.send({ cmd: "schedule.add", when: { kind: "at", at: Date.now() + 1_000 }, prompt: "tidy up" }, () => undefined);
    await until(() => app.heard.some((e) => e.ev === "schedule.ran" && e.code === 0), 40_000);
    app.view.close();
    await pc.stop();
  }, 60_000);

  test("closing the terminal while it is answered does not stop the work", async () => {
    const pc = computer();
    const terminal = pc.terminal("one");
    terminal.type("slow and left alone");
    await until(() => terminal.shown().includes("thinking"));
    const app = await pc.app();
    terminal.type("/exit");
    expect(await terminal.program.exited).toBe(0);
    expect(app.heard.some((e) => e.ev === "done")).toBe(false);
    await until(() => app.heard.some((e) => e.ev === "done" && e.stop === "end_turn"), 30_000);
    app.view.close();
    await pc.stop();
  }, 60_000);

  test("a terminal whose engine is lost starts it again and goes on in the same conversation", async () => {
    const pc = computer();
    const terminal = pc.terminal("one");
    terminal.type("hello before");
    await until(() => terminal.shown().includes("all done here"));
    const before = readEngineRecord(pc.env)!;
    process.kill(before.pid, "SIGKILL");
    await until(() => { const now = readEngineRecord(pc.env); return now !== undefined && now.pid !== before.pid; }, 30_000);
    terminal.type("hello after");
    await until(() => terminal.shown().split("all done here").length === 3, 30_000);
    expect(JSON.stringify(mock.requests.at(-1)!.body.messages)).toContain("hello before");
    terminal.program.kill();
    await pc.stop();
  }, 60_000);
});
