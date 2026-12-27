import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { keep, noteItems, recordText, sharedRecords } from "@navvied/engine";
import { deviceCode, keysOfEpoch, newIdentity, ringWith, sealRecord, sealRing, type EngineEvent } from "@navvied/protocol";
import { CLOUD_NOTES_STAY, CLOUD_RECORD_UNREADABLE, cloudNoteKept } from "../src/cloud-memory.ts";
import { createHub } from "../src/commands/hub.ts";
import { configPath, personalFolder } from "../src/config.ts";
import { memoryPathsFor } from "../src/memory-ui.ts";
import { fakeIO, remove, tempDir, until } from "./helpers.ts";

const dirs: string[] = [];
afterAll(() => { dirs.forEach(remove); });
type Ev = EngineEvent & { [k: string]: any };
const ACCOUNT = "acct-1";

function open(cloud: boolean) {
  const state = tempDir(), work = tempDir();
  dirs.push(state, work);
  const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state };
  mkdirSync(dirname(configPath(env)), { recursive: true });
  writeFileSync(configPath(env), JSON.stringify({ models: {} }), { mode: 0o600 });
  const hub = createHub({ json: false, yes: false, thinking: false, cwd: work, ...(cloud ? { sandboxed: true } : {}) } as never, fakeIO({ env }).io, { watch: false });
  const got: Ev[] = [];
  hub.attach({ owner: true, send: (line) => { got.push(JSON.parse(String(line))); } }, 0);
  const send = async (cmd: object, done: (e: Ev) => boolean): Promise<Ev> => {
    const before = got.length, replies: Ev[] = [];
    hub.command(JSON.stringify(cmd), (line) => { replies.push(JSON.parse(line)); });
    await until(() => [...got.slice(before), ...replies].some(done));
    return [...got.slice(before), ...replies].find(done)!;
  };
  const key = async (): Promise<string> => { await until(() => got.some((e) => e.ev === "memory.cloud")); return got.find((e) => e.ev === "memory.cloud")!.key as string; };
  return { hub, got, send, key, paths: memoryPathsFor(work, personalFolder(env)) };
}

async function sealedFor(sessionKey: string, texts: readonly string[] = ["Prefers short answers."]) {
  const computer = await newIdentity(), ring = ringWith([]), memoryKey = keysOfEpoch(ring, 1)[0]!;
  const scratch = tempDir();
  dirs.push(scratch);
  const file = join(scratch, "memory.md");
  for (const text of texts) keep({ user: file, project: join(scratch, "p", "memory.md") }, { action: "add", scope: "user", text }, { today: "2026-12-24", origin: "user" });
  const unlock = { cmd: "memory.cloud.unlock", account: ACCOUNT, envelope: await sealRing(ring, ACCOUNT, computer, sessionKey), trusted: [computer.publicKey] };
  const sealed = await Promise.all(sharedRecords(file).map(async (r, i) => ({ id: r.id, version: 1, seq: i + 1, epoch: 1, sealed: await sealRecord(memoryKey, ACCOUNT, { id: r.id, version: 1, epoch: 1, deleted: false }, recordText(r)), deleted: false })));
  const records = { cmd: "memory.cloud.records", records: sealed };
  return { unlock, records };
}

const isAccount = (e: Ev): boolean => e.ev === "memory.account";
const isError = (e: Ev): boolean => e.ev === "error";

describe("account memory in a cloud session", () => {
  test("is locked and empty until the account's computer unlocks it; then the session reads the shared records", async () => {
    const c = open(true);
    const key = await c.key();
    expect(await c.send({ cmd: "memory.account" }, isAccount)).toMatchObject({ state: "locked", code: await deviceCode(key) });
    expect(noteItems(c.paths, "user")).toEqual([]);
    const sealed = await sealedFor(key);
    await c.send(sealed.unlock, isAccount);
    expect(await c.send(sealed.records, (e) => isAccount(e) && e.records === 1)).toMatchObject({ state: "on", records: 1 });
    expect(noteItems(c.paths, "user").map((n) => n.body)).toEqual(["Prefers short answers."]);
    expect(await c.send({ cmd: "memory.cloud.refused", id: "r1", reason: "An account keeps at most 10000 records." }, (e) => e.ev === "notice")).toMatchObject({ msg: cloudNoteKept("An account keeps at most 10000 records.") });
  });

  test("records sent before an unlock are refused, and another session's envelope opens nothing", async () => {
    const first = open(true), second = open(true);
    const sealed = await sealedFor(await first.key());
    await second.key();
    expect((await second.send(sealed.records, isError)).msg).toContain("still locked");
    expect((await second.send(sealed.unlock, isError)).msg).toContain("another computer");
    expect(await second.send({ cmd: "memory.account" }, isAccount)).toMatchObject({ state: "locked" });
    expect(noteItems(second.paths, "user")).toEqual([]);
  });

  test("a note kept before the unlock stays and is told once; after the unlock a note kept is sealed and handed to the server", async () => {
    const c = open(true);
    const key = await c.key();
    keep(c.paths, { action: "add", scope: "user", text: "Works in the mornings." }, { today: "2026-12-24", origin: "user" });
    await until(() => c.got.some((e) => e.ev === "notice" && e.msg === CLOUD_NOTES_STAY));
    const sealed = await sealedFor(key);
    const up = await c.send(sealed.unlock, (e) => e.ev === "memory.cloud.write");
    expect(up).toMatchObject({ base: 0, deleted: false });
    await c.send(sealed.records, (e) => isAccount(e) && e.records === 2);
    expect(JSON.stringify(up)).not.toContain("mornings");
    keep(c.paths, { action: "add", scope: "user", text: "Likes dark themes." }, { today: "2026-12-24", origin: "user" });
    await until(() => c.got.filter((e) => e.ev === "memory.cloud.write").length === 2);
    expect(c.got.filter((e) => e.ev === "notice" && e.msg === CLOUD_NOTES_STAY)).toHaveLength(1);
  });

  test("one unreadable record is told and skipped; the records around it are saved, and none of them is sent back as deleted", async () => {
    const c = open(true);
    const sealed = await sealedFor(await c.key(), ["Prefers short answers.", "Unreadable here.", "Works at night."]);
    await c.send(sealed.unlock, isAccount);
    const [first, bad, last] = sealed.records.records;
    const broken = { cmd: "memory.cloud.records", records: [first, { ...bad!, sealed: last!.sealed }, last] };
    expect(await c.send(broken, (e) => e.ev === "notice")).toMatchObject({ msg: CLOUD_RECORD_UNREADABLE });
    expect(noteItems(c.paths, "user").map((n) => n.body).sort()).toEqual(["Prefers short answers.", "Works at night."]);
    keep(c.paths, { action: "add", scope: "user", text: "Likes dark themes." }, { today: "2026-12-24", origin: "user" });
    await until(() => c.got.some((e) => e.ev === "memory.cloud.write"));
    expect(c.got.filter((e) => e.ev === "memory.cloud.write").map((e) => ({ base: e.base, deleted: e.deleted }))).toEqual([{ base: 0, deleted: false }]);
    expect(c.got.filter((e) => e.ev === "error")).toEqual([]);
  });

  test("a computer never takes account memory meant for a cloud session", async () => {
    const c = open(false);
    expect((await c.send({ cmd: "memory.cloud.records", records: [] }, isError)).msg).toContain("only for a cloud session");
  });
});
