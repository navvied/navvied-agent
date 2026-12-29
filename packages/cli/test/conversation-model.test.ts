import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { agentMessage } from "@navvied/engine";
import type { EngineEvent } from "@navvied/protocol";
import { createHub } from "../src/commands/hub.ts";
import { configPath, sessionsDir } from "../src/config.ts";
import { SESSIONS_META_FILE } from "../src/session-meta.ts";
import { endHub, fakeIO, remove, startMockModel, tempDir, until } from "./helpers.ts";

type Heard = EngineEvent & Record<string, any>;
const SILENT_PROGRAM = "#!/bin/sh\nexec sleep 60\n";

let mock: ReturnType<typeof startMockModel>;
const folders: string[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(() => { mock.stop(); folders.forEach(remove); });

function hubWithAProgramAsDefault(home = tempDir()) {
  const command = join(home, "silent-program");
  folders.push(home);
  writeFileSync(command, SILENT_PROGRAM, { mode: 0o755 });
  const env = { HOME: home, XDG_STATE_HOME: home, XDG_CONFIG_HOME: home };
  mkdirSync(dirname(configPath(env)), { recursive: true });
  const own = (model: string) => ({ baseUrl: mock.url, model, window: 100_000 });
  writeFileSync(configPath(env), JSON.stringify({ default: "program", models: { program: { command, adapter: "stream", window: 200_000 }, chosen: own("chosen-model"), second: own("second-model") } }), { mode: 0o600 });
  return createHub({ json: false, yes: false, thinking: false, cwd: home } as never, fakeIO({ env }).io, { watch: false });
}

function windowOn(hub: ReturnType<typeof createHub>) {
  const heard: Heard[] = [];
  const client = hub.attach({ owner: true, send: (line) => { heard.push(JSON.parse(String(line))); } }, 0);
  const send = (cmd: object): void => { client.command(JSON.stringify(cmd)); };
  const current = (): string | undefined => heard.findLast((e) => e.ev === "caps")?.models?.find((m: { current?: boolean }) => m.current)?.id;
  const ended = (): number => heard.filter((e) => e.ev === "done").length;
  return { heard, client, send, current, ended };
}

type Window = ReturnType<typeof windowOn>;

async function conversationOn(w: Window, model: string, name: string): Promise<string> {
  w.send({ cmd: "new" });
  w.send({ cmd: "model", id: model });
  await until(() => w.current() === model);
  const before = w.ended();
  w.send({ cmd: "prompt", text: `hello ${name}`, qid: `${name}-1`, fresh: true });
  await until(() => w.ended() > before);
  const id = w.heard.findLast((e) => e.ev === "session" || e.ev === "loaded")!.id as string;
  w.send({ cmd: "rename", id, title: name });
  return id;
}

const readBy = (text: string): string | undefined => (mock.requests.find((r) => JSON.stringify(r.body.messages.at(-1)).includes(text))?.body as { model?: string } | undefined)?.model;

const readerOf = (from: string, body: string): string | undefined => readBy(JSON.stringify(agentMessage({ from, kind: "message" }, body)).slice(1, -1));

async function laterWindow(hub: ReturnType<typeof createHub>, id: string): Promise<Window> {
  const later = windowOn(hub);
  later.send({ cmd: "view" });
  await until(() => later.current() === "program");
  later.send({ cmd: "load", id });
  await until(() => later.heard.some((e) => e.ev === "loaded" && e.id === id));
  return later;
}

const PATIENCE = 60_000;

describe("a conversation keeps its model", () => {
  test("in a window opened later, when the default is another program", async () => {
    const hub = hubWithAProgramAsDefault(), first = windowOn(hub);
    const id = await conversationOn(first, "chosen", "PAPAYA");
    first.client.detach();
    const later = await laterWindow(hub, id);
    expect(later.current()).toBe("chosen");
    later.send({ cmd: "prompt", text: "still the same model", qid: "later" });
    await until(() => later.ended() > 0);
    expect(readBy("still the same model")).toBe("chosen-model");
    await endHub(hub);
  }, PATIENCE);

  test("until the person changes it in one window, and then in every later one", async () => {
    const hub = hubWithAProgramAsDefault(), first = windowOn(hub);
    const id = await conversationOn(first, "chosen", "PAPAYA");
    first.send({ cmd: "model", id: "second" });
    await until(() => first.current() === "second");
    first.client.detach();
    const later = await laterWindow(hub, id);
    expect(later.current()).toBe("second");
    await endHub(hub);
  }, PATIENCE);

  test("after the engine is closed and opened again", async () => {
    const home = tempDir(), hub = hubWithAProgramAsDefault(home);
    const id = await conversationOn(windowOn(hub), "second", "PAPAYA");
    await endHub(hub);
    const again = hubWithAProgramAsDefault(home), later = await laterWindow(again, id);
    expect(later.current()).toBe("second");
    await endHub(again);
  }, PATIENCE);

  test("one saved before models were kept opens on a model that knows it, never on a program that does not", async () => {
    const home = tempDir(), hub = hubWithAProgramAsDefault(home);
    const id = await conversationOn(windowOn(hub), "second", "PAPAYA");
    await endHub(hub);
    const file = join(dirname(sessionsDir({ HOME: home, XDG_STATE_HOME: home, XDG_CONFIG_HOME: home })), SESSIONS_META_FILE);
    const { models: _models, ...older } = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify(older));
    const again = hubWithAProgramAsDefault(home), later = await laterWindow(again, id);
    expect(later.current()).toBe("chosen");
    await endHub(again);
  }, PATIENCE);

  test("when another conversation of the same window runs on another model", async () => {
    const hub = hubWithAProgramAsDefault(), only = windowOn(hub);
    const papaya = await conversationOn(only, "chosen", "PAPAYA"), mango = await conversationOn(only, "second", "MANGO");
    only.send({ cmd: "load", id: papaya });
    await until(() => only.heard.findLast((e) => e.ev === "loaded")?.id === papaya);
    expect(only.current()).toBe("chosen");
    only.send({ cmd: "load", id: mango });
    await until(() => only.heard.findLast((e) => e.ev === "loaded")?.id === mango);
    expect(only.current()).toBe("second");
    await endHub(hub);
  }, PATIENCE);

  test("when a message of another agent wakes it", async () => {
    const hub = hubWithAProgramAsDefault(), first = windowOn(hub), other = windowOn(hub);
    await conversationOn(first, "chosen", "PAPAYA");
    first.client.detach();
    other.send({ cmd: "view" });
    await until(() => other.current() === "program");
    await conversationOn(other, "second", "MANGO");
    other.send({ cmd: "prompt", text: "message agent PAPAYA say hello", qid: "m1" });
    await until(() => other.ended() > 1);
    await until(() => readerOf("MANGO", "say hello") !== undefined);
    expect(readerOf("MANGO", "say hello")).toBe("chosen-model");
    await endHub(hub);
  }, PATIENCE);
});

describe("a message on its way", () => {
  test("is not lost when the model of its conversation is changed at that moment", async () => {
    const hub = hubWithAProgramAsDefault(), sender = windowOn(hub), reader = windowOn(hub);
    await conversationOn(sender, "chosen", "MANGO");
    reader.send({ cmd: "view" });
    await until(() => reader.current() === "program");
    await conversationOn(reader, "chosen", "PAPAYA");
    reader.send({ cmd: "model", id: "program" });
    await until(() => reader.current() === "program");
    reader.send({ cmd: "prompt", text: "hello from the person", qid: "p1" });
    sender.send({ cmd: "prompt", text: "message agent PAPAYA count the doors", qid: "m1" });
    await until(() => sender.heard.some((e) => e.ev === "tool" && e.name === "Agents" && e.status === "done"));
    reader.send({ cmd: "model", id: "second" });
    await until(() => readerOf("MANGO", "count the doors") !== undefined);
    await endHub(hub);
  }, PATIENCE);
});
