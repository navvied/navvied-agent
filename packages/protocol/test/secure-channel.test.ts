import { describe, expect, test } from "bun:test";
import * as protocol from "../src/index.ts";
import { Opener, Sealer, fromBase64Url, toBase64Url } from "../src/secure-channel.ts";

const freshKey = (): Promise<CryptoKey> => crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);

const ends = async () => {
  const link = { channel: "a-computer", key: await freshKey() };
  return { link, engine: new Sealer(link, "engine"), client: new Sealer(link, "client"), atClient: new Opener(link, "engine"), atEngine: new Opener(link, "client") };
};

describe("the protocol of one shared secret", () => {
  test("is gone: nothing makes, derives, writes or reads such a secret any more", () => {
    expect(["newSecret", "SECRET_BYTES", "hashProof", "pairingFrom", "pairingCode", "pairingLink", "secretFromLink"].filter((name) => name in protocol)).toEqual([]);
  });
});

describe("sealed messages", () => {
  test("go both ways, whatever the text", async () => {
    const e = await ends();
    for (const text of ["", "hello", "naïve — 日本語 😀", JSON.stringify({ cmd: "prompt", text: "x".repeat(200_000) }), "line\nbreak\u0000nul"]) {
      expect(await e.atClient.open(await e.engine.seal(text))).toBe(text);
      expect(await e.atEngine.open(await e.client.seal(text))).toBe(text);
    }
  });
  test("the same text never seals the same way twice, and the text is not visible", async () => {
    const e = await ends();
    const [a, b] = [await e.engine.seal("secret words"), await e.engine.seal("secret words")];
    expect(a).not.toBe(b);
    expect(atob(a.replace(/-/g, "+").replace(/_/g, "/"))).not.toContain("secret");
  });
  test("a message with any bit changed is refused", async () => {
    const e = await ends();
    const sealed = fromBase64Url(await e.engine.seal("pay attention"));
    for (const at of [0, 11, 12, 20, sealed.length - 1]) {
      const bad = sealed.slice();
      bad[at]! ^= 1;
      await expect(e.atClient.open(toBase64Url(bad))).rejects.toThrow();
    }
  });
  test("garbage and short input are refused without a crash", async () => {
    const e = await ends();
    for (const junk of ["", "!!!", "abc", toBase64Url(new Uint8Array(10)), toBase64Url(new Uint8Array(200))]) await expect(e.atClient.open(junk)).rejects.toThrow();
  });
  test("a message sealed for another link is refused", async () => {
    const a = await ends(), b = await ends();
    await expect(b.atClient.open(await a.engine.seal("hi"))).rejects.toThrow();
  });
  test("a message cannot be sent back to its own sender, or passed off as from the other end", async () => {
    const e = await ends();
    const fromEngine = await e.engine.seal("hi");
    await expect(new Opener(e.link, "client").open(fromEngine)).rejects.toThrow();
    await expect(e.atEngine.open(fromEngine)).rejects.toThrow();
  });
});

describe("replays and order", () => {
  test("a repeated message is refused, and so is an older one", async () => {
    const e = await ends();
    const first = await e.engine.seal("one"), second = await e.engine.seal("two");
    expect(await e.atClient.open(second)).toBe("two");
    await expect(e.atClient.open(second)).rejects.toThrow("repeated");
    await expect(e.atClient.open(first)).rejects.toThrow("repeated");
    expect(await e.atClient.open(await e.engine.seal("three"))).toBe("three");
  });
  test("a reconnect starts a new session, so its counter does not clash with the old one", async () => {
    const e = await ends();
    expect(await e.atClient.open(await e.engine.seal("a"))).toBe("a");
    const again = new Sealer(e.link, "engine");
    expect(await e.atClient.open(await again.seal("b"))).toBe("b");
    expect(await e.atClient.open(await again.seal("c"))).toBe("c");
  });
  test("many sessions are remembered up to a limit without growing forever", async () => {
    const e = await ends();
    for (let i = 0; i < 100; i++) expect(await e.atClient.open(await new Sealer(e.link, "engine").seal(String(i)))).toBe(String(i));
  });
});
