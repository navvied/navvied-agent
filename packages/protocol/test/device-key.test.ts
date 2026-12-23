import { describe, expect, test } from "bun:test";
import {
  Opener, Sealer, answerLink, computerIdOf, computerRegistrationSigned, signComputerRegistration, deviceCode, exportIdentity, fromBase64Url, importIdentity, inviteFromLink, keyHashOf,
  isHandshake, newIdentity, offerLink, inviteLink, relayHelloSigned, signRelayHello, toBase64Url,
} from "../src/index.ts";

const anyone = (): boolean => true;
const parsed = (frame: string): Record<string, string> => JSON.parse(new TextDecoder().decode(fromBase64Url(frame))) as Record<string, string>;
const framed = (value: object): string => toBase64Url(new TextEncoder().encode(JSON.stringify(value)));

const pair = async () => {
  const computer = await newIdentity(), device = await newIdentity();
  return { computer, device, id: await computerIdOf(computer.publicKey) };
};

describe("a key read back from where it was kept", () => {
  test("signs, and cannot be taken out of memory again", async () => {
    const read = await importIdentity(await exportIdentity(await newIdentity(true)));
    expect(read.privateKey.extractable).toBe(false);
    const hello = { nonce: "n", role: "client" as const, channel: "c" };
    expect(await relayHelloSigned(read.publicKey, await signRelayHello(read, hello), hello)).toBe(true);
  });
});

describe("a computer and a device that each hold their own key", () => {
  test("an offer and an answer read as a handshake; a sealed message, plain text and a broken frame do not", async () => {
    const { computer, device, id } = await pair();
    const offered = await offerLink(device, id);
    const answered = await answerLink(computer, offered.frame, anyone);
    const sealed = await new Sealer(answered.link, "engine").seal("hello");
    expect([offered.frame, answered.frame, sealed, framed({ k: "only" }), "not base64!"].map(isHandshake)).toEqual([true, true, false, false, false]);
  });

  test("the computer's id is made from its public key, so no other key can stand behind it", async () => {
    const a = await newIdentity(), b = await newIdentity();
    expect(await computerIdOf(a.publicKey)).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(await computerIdOf(a.publicKey)).not.toBe(await computerIdOf(b.publicKey));
    expect((await keyHashOf(a.publicKey)).startsWith(await computerIdOf(a.publicKey))).toBe(true);
  });

  test("a private key cannot be taken out unless it was made to be saved, and a saved one comes back the same", async () => {
    const page = await newIdentity();
    expect(page.privateKey.extractable).toBe(false);
    await expect(exportIdentity(page)).rejects.toThrow();
    const made = await newIdentity(true);
    const again = await importIdentity(await exportIdentity(made));
    expect(again.publicKey).toBe(made.publicKey);
    const hello = { nonce: "n", role: "engine" as const, channel: "c" };
    expect(await relayHelloSigned(made.publicKey, await signRelayHello(again, hello), hello)).toBe(true);
  });

  test("a hello to the relay holds only for its own challenge, role and channel", async () => {
    const { computer, device } = await pair();
    const hello = { nonce: "nonce-1", role: "client" as const, channel: "channel-1" };
    const signature = await signRelayHello(device, hello);
    expect(await relayHelloSigned(device.publicKey, signature, hello)).toBe(true);
    expect(await relayHelloSigned(device.publicKey, signature, { ...hello, nonce: "nonce-2" })).toBe(false);
    expect(await relayHelloSigned(device.publicKey, signature, { ...hello, role: "engine" })).toBe(false);
    expect(await relayHelloSigned(device.publicKey, signature, { ...hello, channel: "channel-2" })).toBe(false);
    expect(await relayHelloSigned(computer.publicKey, signature, hello)).toBe(false);
    expect(await relayHelloSigned("not a key", signature, hello)).toBe(false);
    expect(await relayHelloSigned(device.publicKey, "not a signature", hello)).toBe(false);
  });

  test("a computer's registration is signed for its own key and for one sign-in only", async () => {
    const { computer, device } = await pair();
    const proof = await signComputerRegistration(computer, "nv_token-1");
    expect(await computerRegistrationSigned(computer.publicKey, proof, "nv_token-1")).toBe(true);
    expect(await computerRegistrationSigned(computer.publicKey, proof, "nv_token-2")).toBe(false);
    expect(await computerRegistrationSigned(device.publicKey, proof, "nv_token-1")).toBe(false);
    expect(await computerRegistrationSigned(computer.publicKey, "junk", "nv_token-1")).toBe(false);
  });

  test("the handshake gives both ends the same fresh key, and the computer learns which device it is", async () => {
    const { computer, device, id } = await pair();
    const connect = async () => {
      const offered = await offerLink(device, id);
      const answered = await answerLink(computer, offered.frame, anyone);
      return { ...answered, mine: await offered.finish(answered.frame) };
    };
    const first = await connect(), second = await connect();
    expect(first.device).toBe(device.publicKey);
    const sealed = await new Sealer(first.mine, "client").seal("hello computer");
    expect(await new Opener(first.link, "client").open(sealed)).toBe("hello computer");
    expect(await new Opener(first.mine, "engine").open(await new Sealer(first.link, "engine").seal("hello device"))).toBe("hello device");
    await expect(new Opener(second.link, "client").open(sealed)).rejects.toThrow("could not open");
  });

  test("a device the computer does not admit gets no answer", async () => {
    const { computer, device, id } = await pair();
    const offered = await offerLink(device, id);
    await expect(answerLink(computer, offered.frame, () => false)).rejects.toThrow("not admitted");
  });

  test("whoever sits in the middle cannot put its own key in on either side", async () => {
    const { computer, device, id } = await pair();
    const middle = await newIdentity();
    const offered = await offerLink(device, id);
    const theirs = parsed((await offerLink(middle, id)).frame);
    const swapped = framed({ ...parsed(offered.frame), e: theirs.e });
    await expect(answerLink(computer, swapped, anyone)).rejects.toThrow("not signed");
    const answered = parsed((await answerLink(computer, offered.frame, anyone)).frame);
    await expect(offered.finish(framed({ ...answered, e: theirs.e }))).rejects.toThrow("not signed");
    await expect(offered.finish(framed({ ...answered, k: middle.publicKey }))).rejects.toThrow("another computer");
  });

  test("an answer to another offer, and anything that is not a handshake, is refused", async () => {
    const { computer, device, id } = await pair();
    const first = await offerLink(device, id), second = await offerLink(device, id);
    const answered = await answerLink(computer, first.frame, anyone);
    await expect(second.finish(answered.frame)).rejects.toThrow("not signed");
    const elsewhere = await offerLink(device, await computerIdOf((await newIdentity()).publicKey));
    await expect(answerLink(computer, elsewhere.frame, anyone)).rejects.toThrow("not signed");
    for (const junk of ["", "%%%", framed({ k: 1 }), framed([]), toBase64Url(new Uint8Array(40))]) {
      await expect(answerLink(computer, junk, anyone)).rejects.toThrow("not a handshake");
      await expect(first.finish(junk)).rejects.toThrow("not a handshake");
    }
  });

  test("a pairing link carries the computer's id and a one-time device key, after the # only", async () => {
    const { device, id } = await pair();
    const invite = await newIdentity(true);
    const link = inviteLink("https://navvied.com/", id, await exportIdentity(invite));
    expect(link.startsWith(`https://navvied.com/#relay=${id}.`)).toBe(true);
    const read = inviteFromLink(new URL(link).hash);
    expect(read?.computer).toBe(id);
    expect((await importIdentity(read!.invite)).publicKey).toBe(invite.publicKey);
    expect(inviteFromLink("#relay=short")).toBeUndefined();
    expect(inviteFromLink("#nothing")).toBeUndefined();
    expect(await deviceCode(invite.publicKey)).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
    expect(await deviceCode(invite.publicKey)).not.toBe(await deviceCode(device.publicKey));
  });
});
