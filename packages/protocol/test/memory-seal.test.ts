import { describe, expect, test } from "bun:test";
import { newIdentity } from "../src/device-key.ts";
import { agreementKeySigned, importAgreementKey, newAgreementKey, newMemoryKey, openRecord, sealRecord, signAgreementKey, unwrapMemoryKey, wrapMemoryKey } from "../src/memory-seal.ts";

describe("the memory key between computers", () => {
  test("only the computer it was sealed for opens it, and only from a sender it trusts", async () => {
    const a = await newIdentity(), b = await newIdentity(), stranger = await newIdentity();
    const bAgree = (await newAgreementKey()).key, otherAgree = (await newAgreementKey()).key;
    const key = newMemoryKey();
    const env = await wrapMemoryKey(key, "acct1", a, bAgree.publicKey);
    expect(await unwrapMemoryKey(env, "acct1", bAgree, new Set([a.publicKey]))).toEqual(key);
    await expect(unwrapMemoryKey(env, "acct1", otherAgree, new Set([a.publicKey]))).rejects.toThrow("another computer");
    await expect(unwrapMemoryKey(env, "acct1", bAgree, new Set([stranger.publicKey]))).rejects.toThrow("not trusted");
    await expect(unwrapMemoryKey({ ...env, from: stranger.publicKey }, "acct1", bAgree, new Set([stranger.publicKey]))).rejects.toThrow("not signed");
    await expect(unwrapMemoryKey(env, "acct2", bAgree, new Set([a.publicKey]))).rejects.toThrow("not signed");
    const flipped = env.sealed.slice(0, -2) + (env.sealed.at(-2) === "A" ? "B" : "A") + env.sealed.at(-1);
    await expect(unwrapMemoryKey({ ...env, sealed: flipped }, "acct1", bAgree, new Set([a.publicKey]))).rejects.toThrow();
    expect(b.publicKey).not.toBe(a.publicKey);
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
    const sealed = await sealRecord(key, "acct1", "r1", 3, "Prefers short answers.");
    expect(sealed).not.toContain("short");
    expect(await openRecord(key, "acct1", "r1", 3, sealed)).toBe("Prefers short answers.");
    for (const [acct, id, v] of [["acct2", "r1", 3], ["acct1", "r2", 3], ["acct1", "r1", 4]] as const) await expect(openRecord(key, acct, id, v, sealed)).rejects.toThrow();
    await expect(openRecord(newMemoryKey(), "acct1", "r1", 3, sealed)).rejects.toThrow();
    expect(await sealRecord(key, "acct1", "r1", 3, "x")).not.toBe(await sealRecord(key, "acct1", "r1", 3, "x"));
  });
});
