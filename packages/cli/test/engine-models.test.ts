import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { configPath, loadConfig, localDir, resolveModel } from "../src/config.ts";
import { visionFor } from "../src/create.ts";
import { readNote } from "../src/llama-server.ts";
import { ONLY_THE_ENGINE } from "../src/local-models.ts";
import { ModelServers } from "../src/model-servers.ts";
import { createHub } from "../src/commands/hub.ts";
import { fakeIO, fakeSystem, remove, tempDir, until } from "./helpers.ts";

const dirs: string[] = [];
const killers: (() => void)[] = [];
afterAll(() => { killers.forEach((kill) => kill()); dirs.forEach(remove); });
const win = process.platform === "win32";
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const dir = (): string => { const d = tempDir(); dirs.push(d); return d; };
const run = async (argv: string[]) => { const r = Bun.spawnSync(argv); return { code: r.exitCode ?? 1, output: r.stdout.toString() }; };

function standIn(at: string): string {
  const file = join(at, "llama-server");
  writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dir, "fake-llama.ts")}" "$@"\n`);
  chmodSync(file, 0o755);
  return file;
}

function leftBehind(local: string, note: string): number {
  const orphan = Bun.spawn(["sleep", "30"]);
  killers.push(() => orphan.kill());
  mkdirSync(local, { recursive: true });
  writeFileSync(join(local, note), JSON.stringify({ pid: orphan.pid, binary: "sleep", port: 1, startedAt: 1 }));
  return orphan.pid;
}

function computer() {
  const state = dir(), work = dir();
  const env: Record<string, string> = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state };
  const system = fakeSystem({ runs: { "ps ": (argv) => run(argv) } });
  const open = (engine: boolean) => {
    const hub = createHub({ json: false, yes: false, thinking: false, cwd: work }, fakeIO({ env, system }).io, { watch: false, ...(engine ? { engine: true } : {}) });
    const told: { ev: string; msg?: string }[] = [];
    const send = (command: object): void => hub.command(JSON.stringify(command), () => undefined);
    hub.attach({ send: (line) => { told.push(JSON.parse(String(line))); } }, 0);
    return { hub, told, send };
  };
  return { env, local: localDir(env), open };
}

describe.skipIf(win)("the engine alone owns the model servers", () => {
  test("a view's own hub never stops a server another program runs, and starts none: it says who does", async () => {
    const c = computer();
    const pids = [leftBehind(c.local, "server.json"), leftBehind(c.local, "vision-server.json")];
    const view = c.open(false);
    view.send({ cmd: "local.run", repo: "org/tiny", file: "tiny-Q4_K_M.gguf" });
    await until(() => view.told.some((e) => e.ev === "error" && e.msg === ONLY_THE_ENGINE));
    await view.hub.stop();
    expect(pids.map(alive)).toEqual([true, true]);
    expect(["server.json", "vision-server.json"].map((note) => existsSync(join(c.local, note)))).toEqual([true, true]);
  });

  test("at its start the engine stops the servers a crash left behind, the chat one and the picture one", async () => {
    const c = computer();
    const pids = [leftBehind(c.local, "server.json"), leftBehind(c.local, "vision-server.json")];
    const engine = c.open(true);
    await until(() => !pids.some(alive));
    expect(["server.json", "vision-server.json"].map((note) => existsSync(join(c.local, note)))).toEqual([false, false]);
    await engine.hub.stop();
  });

  test("stopping ends a server that is still loading, and nothing is started after it", async () => {
    const at = dir(), started = join(at, "args.json");
    const servers = new ModelServers(at, run);
    const input = { binary: standIn(at), model: "m", window: 1024, layers: 0, alias: "a" };
    process.env.FAKE_LLAMA = "hang";
    process.env.FAKE_LLAMA_ARGS = started;
    try {
      const loading = servers.start("chat", input);
      await until(() => existsSync(started));
      const { pid } = JSON.parse(readFileSync(started, "utf8")) as { pid: number };
      await servers.stop();
      expect(alive(pid)).toBe(false);
      expect(await loading).toEqual({ error: "The model was stopped while it loaded." });
      expect(await servers.start("chat", input)).toEqual({ error: "navvied's engine is stopping." });
      expect(readNote(join(at, "server.json"))).toBeUndefined();
    } finally { delete process.env.FAKE_LLAMA; delete process.env.FAKE_LLAMA_ARGS; }
  });

  test("stopping ends the picture model with the rest", async () => {
    const at = dir();
    for (const name of ["vlm.gguf", "mmproj.gguf"]) writeFileSync(join(at, name), "x");
    const servers = new ModelServers(at, run);
    const vision = servers.vision({ server: standIn(at), model: join(at, "vlm.gguf"), mmproj: join(at, "mmproj.gguf") })!;
    await vision.stream({ system: "s", tools: [], messages: [{ role: "user", content: [{ type: "text", text: "what is this?" }] }] }, new AbortController().signal, { text() {}, thought() {}, toolStarted() {} });
    const { pid } = readNote(join(at, "vision-server.json"))!;
    await servers.stop();
    expect(alive(pid)).toBe(false);
  });

  test("outside the engine a picture model of this computer is not offered, and the engine's is", () => {
    const at = dir();
    for (const name of ["vlm.gguf", "mmproj.gguf"]) writeFileSync(join(at, name), "x");
    const env = { HOME: at, XDG_STATE_HOME: at, XDG_CONFIG_HOME: at };
    const path = configPath(env);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, JSON.stringify({ models: { m: { baseUrl: "http://127.0.0.1:1/v1", model: "x" } }, media: { vision: { local: { server: standIn(at), model: join(at, "vlm.gguf"), mmproj: join(at, "mmproj.gguf") } } } }));
    const file = loadConfig(path, env);
    if (!file.ok) throw new Error(file.error);
    const model = resolveModel("m", file.value, env, path);
    if (!model.ok) throw new Error(model.error);
    const servers = new ModelServers(at, run);
    expect(visionFor(file.value, model.value, env, path)).toBeUndefined();
    expect(visionFor(file.value, model.value, env, path, (config) => servers.vision(config))).toBeDefined();
  });
});

test("one file of the program starts a model server or looks for one left behind: the engine's owner", () => {
  const root = join(import.meta.dir, "..", "src");
  const sources = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? sources(join(folder, entry.name)) : entry.name.endsWith(".ts") && entry.name !== "web-assets.ts" ? [join(folder, entry.name)] : []));
  const users = sources(root).filter((file) => /\b(startServer|reapOrphan)\b.*from "\.\.?\/(.*\/)?llama-server\.ts"/.test(readFileSync(file, "utf8")));
  expect(users.map((file) => relative(root, file).replaceAll("\\", "/"))).toEqual(["model-servers.ts"]);
});
