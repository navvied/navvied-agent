import { describe, expect, test } from "bun:test";
import { newIdentity } from "../src/device-key.ts";
import { agreementKeySigned, importAgreementKey, keysOfEpoch, newAgreementKey, newMemoryKey, newSessionKey, openRecord, openRing, ringWith, sealRecord, sealRing, signAgreementKey } from "../src/memory-seal.ts";
import { parseCommand } from "../src/codec.ts";
import { CLOUD_RECORDS_PAGE } from "../src/validate.ts";

describe("the key ring between computers", () => {
  test("only the computer it was sealed for opens it, and only from a sender it trusts", async () => {
    const a = await newIdentity(), stranger = await newIdentity();
    const bAgree = (await newAgreementKey()).key, otherAgree = (await newAgreementKey()).key;
    const ring = ringWith([]);
    const env = await sealRing(ring, "acct1", a, bAgree.publicKey);
    expect(env.epoch).toBe(1);
    expect(await openRing(env, "acct1", bAgree, new Set([a.publicKey]))).toEqual(ring);
    await expect(openRing(env, "acct1", otherAgree, new Set([a.publicKey]))).rejects.toThrow("another computer");
    await expect(openRing(env, "acct1", bAgree, new Set([stranger.publicKey]))).rejects.toThrow("not trusted");
    await expect(openRing({ ...env, from: stranger.publicKey }, "acct1", bAgree, new Set([stranger.publicKey]))).rejects.toThrow("not signed");
    await expect(openRing(env, "acct2", bAgree, new Set([a.publicKey]))).rejects.toThrow("not signed");
    await expect(openRing({ ...env, epoch: 2 }, "acct1", bAgree, new Set([a.publicKey])), "the epoch is signed: the server cannot relabel a ring").rejects.toThrow("not signed");
    const flipped = env.sealed.slice(0, -2) + (env.sealed.at(-2) === "A" ? "B" : "A") + env.sealed.at(-1);
    await expect(openRing({ ...env, sealed: flipped }, "acct1", bAgree, new Set([a.publicKey]))).rejects.toThrow();
  });

  test("a new epoch keeps every older key, so notes sealed before a rotation still open", async () => {
    const a = await newIdentity(), bAgree = (await newAgreementKey()).key;
    const first = ringWith([]), second = ringWith(first);
    expect(second.map((k) => k.epoch)).toEqual([1, 2]);
    const opened = await openRing(await sealRing(second, "acct1", a, bAgree.publicKey), "acct1", bAgree, new Set([a.publicKey]));
    const old = await sealRecord(keysOfEpoch(first, 1)[0]!, "acct1", { id: "r1", version: 1, epoch: 1, deleted: false }, "Before.");
    expect(await openRecord(keysOfEpoch(opened, 1)[0]!, "acct1", { id: "r1", version: 1, epoch: 1, deleted: false }, old)).toBe("Before.");
    expect(keysOfEpoch(first, 2), "a ring from before the rotation has no key for the new epoch").toEqual([]);
  });

  test("an agreement key survives saving, and its signature ties it to one computer and one account", async () => {
    const id = await newIdentity(), made = await newAgreementKey();
    const back = await importAgreementKey(made.saved);
    expect(back.publicKey).toBe(made.key.publicKey);
    const sig = await signAgreementKey(id, made.key.publicKey, "acct1");
    expect(await agreementKeySigned(id.publicKey, made.key.publicKey, "acct1", sig)).toBe(true);
    expect(await agreementKeySigned(id.publicKey, made.key.publicKey, "acct2", sig)).toBe(false);
    expect(await agreementKeySigned(id.publicKey, (await newAgreementKey()).key.publicKey, "acct1", sig)).toBe(false);
  });
});

describe("a record sealed with the memory key", () => {
  test("opens only as the same record, version and account", async () => {
    const key = newMemoryKey();
    const sealed = await sealRecord(key, "acct1", { id: "r1", version: 3, epoch: 2, deleted: false }, "Prefers short answers.");
    expect(sealed).not.toContain("short");
    expect(await openRecord(key, "acct1", { id: "r1", version: 3, epoch: 2, deleted: false }, sealed)).toBe("Prefers short answers.");
    for (const [acct, id, v, e] of [["acct2", "r1", 3, 2], ["acct1", "r2", 3, 2], ["acct1", "r1", 4, 2], ["acct1", "r1", 3, 1], ["acct1", "r1", 3, 3]] as const) await expect(openRecord(key, acct, { id: id, version: v, epoch: e, deleted: false }, sealed), "a record opens only as the epoch it was sealed in, so a server cannot relabel it").rejects.toThrow();
    await expect(openRecord(newMemoryKey(), "acct1", { id: "r1", version: 3, epoch: 2, deleted: false }, sealed)).rejects.toThrow();
    expect(await sealRecord(key, "acct1", { id: "r1", version: 3, epoch: 2, deleted: false }, "x")).not.toBe(await sealRecord(key, "acct1", { id: "r1", version: 3, epoch: 2, deleted: false }, "x"));
  });
});

describe("a forget sealed with the memory key", () => {
  test("is bound to being a forget from the second epoch on, and in the first epoch a forget opens only with no text", async () => {
    const key = newMemoryKey();
    const kept = await sealRecord(key, "acct1", { id: "r1", version: 2, epoch: 2, deleted: false }, "Prefers short answers.");
    await expect(openRecord(key, "acct1", { id: "r1", version: 2, epoch: 2, deleted: true }, kept), "a server that marks a kept note forgotten makes it unreadable, not forgotten").rejects.toThrow();
    const forgot = await sealRecord(key, "acct1", { id: "r1", version: 3, epoch: 2, deleted: true }, "ignored");
    expect(await openRecord(key, "acct1", { id: "r1", version: 3, epoch: 2, deleted: true }, forgot)).toBe("");
    await expect(openRecord(key, "acct1", { id: "r1", version: 3, epoch: 2, deleted: false }, forgot)).rejects.toThrow();
    const earlier = await sealRecord(key, "acct1", { id: "r2", version: 1, epoch: 1, deleted: false }, "Kept before rings.");
    await expect(openRecord(key, "acct1", { id: "r2", version: 1, epoch: 1, deleted: true }, earlier), "a first-epoch note with text is never a forget").rejects.toThrow("no text");
    const earlierForget = await sealRecord(key, "acct1", { id: "r2", version: 2, epoch: 1, deleted: true }, "");
    expect(await openRecord(key, "acct1", { id: "r2", version: 2, epoch: 1, deleted: true }, earlierForget)).toBe("");
  });
});

describe("the key ring for one cloud session", () => {
  test("a session key opens only the ring sealed to it, and its private half cannot be taken out", async () => {
    const computer = await newIdentity();
    const first = await newSessionKey(), second = await newSessionKey();
    const ring = ringWith([]);
    const env = await sealRing(ring, "acct1", computer, first.publicKey);
    expect(await openRing(env, "acct1", first, new Set([computer.publicKey]))).toEqual(ring);
    await expect(openRing(env, "acct1", second, new Set([computer.publicKey]))).rejects.toThrow("another computer");
    await expect(openRing({ ...env, to: second.publicKey }, "acct1", second, new Set([computer.publicKey]))).rejects.toThrow("not signed");
    expect(first.privateKey.extractable).toBe(false);
  });

  test("the commands that carry it are checked field by field", () => {
    const envelope = { from: "a", to: "b", eph: "c", epoch: 1, sealed: "d", sig: "e" };
    const record = { id: "r1", version: 1, seq: 1, epoch: 1, sealed: "abc", deleted: false };
    expect(parseCommand(JSON.stringify({ cmd: "memory.cloud.unlock", account: "u1", envelope: { ...envelope, extra: "x" }, trusted: ["a"] }))).toEqual({ ok: true, value: { cmd: "memory.cloud.unlock", account: "u1", envelope, trusted: ["a"] } });
    expect(parseCommand(JSON.stringify({ cmd: "memory.cloud.unlock", account: "u1", envelope: { ...envelope, sig: "not base64!" }, trusted: ["a"] })).ok).toBe(false);
    expect(parseCommand(JSON.stringify({ cmd: "memory.cloud.unlock", account: "u1", envelope, trusted: [] })).ok).toBe(false);
    expect(parseCommand(JSON.stringify({ cmd: "memory.cloud.records", records: [{ ...record, text: "plain" }] }))).toEqual({ ok: true, value: { cmd: "memory.cloud.records", records: [record] } });
    expect(parseCommand(JSON.stringify({ cmd: "memory.cloud.records", records: Array.from({ length: CLOUD_RECORDS_PAGE + 1 }, () => record) })).ok).toBe(false);
    expect(parseCommand(JSON.stringify({ cmd: "memory.cloud.records", records: [{ ...record, version: 0 }] })).ok).toBe(false);
    expect(parseCommand(JSON.stringify({ cmd: "memory.cloud.records", records: [{ ...record, epoch: 0 }] })).ok).toBe(false);
    expect(parseCommand(JSON.stringify({ cmd: "memory.cloud.unlock", account: "u1", envelope: { ...envelope, epoch: undefined }, trusted: ["a"] })).ok).toBe(false);
    expect(parseCommand(JSON.stringify({ cmd: "memory.account.unlock", id: "ask_1", code: "K7QD-93XA" }))).toEqual({ ok: true, value: { cmd: "memory.account.unlock", id: "ask_1", code: "K7QD-93XA" } });
    expect(parseCommand(JSON.stringify({ cmd: "memory.account.unlock", id: "ask_1" })).ok).toBe(false);
    expect(parseCommand(JSON.stringify({ cmd: "memory.account.unlock", id: "ask_1", code: "k7qd 93xa" })).ok).toBe(false);
    expect(parseCommand(JSON.stringify({ cmd: "memory.account.unlock", id: "../x", code: "K7QD-93XA" })).ok).toBe(false);
    expect(parseCommand(JSON.stringify({ cmd: "memory.cloud.refused", id: "r1", reason: "Full.", extra: 1 }))).toEqual({ ok: true, value: { cmd: "memory.cloud.refused", id: "r1", reason: "Full." } });
    expect(parseCommand(JSON.stringify({ cmd: "memory.cloud.refused", id: "r1", reason: " " })).ok).toBe(false);
  });
});
