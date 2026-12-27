import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { computerIdOf, computerRegistrationSigned } from "@navvied/protocol";
import { computerName, connectThisComputer, disconnectThisComputer, relayUrlFor } from "../src/computer.ts";
import { MOST_RETRY_AFTER_MS } from "@navvied/protocol";
import { computerEventOf, followComputer, type ComputerEvent } from "../src/computer-events.ts";
import { computerIdentity, savedComputerId } from "../src/computer-identity.ts";
import { ACCOUNT, fakeAccount } from "./fake-account.ts";
import { until } from "./helpers.ts";

const keyFile = (): string => join(mkdtempSync(join(tmpdir(), "computer-")), "computer-key.json");

describe("the key of this computer", () => {
  test("is made once, is the same for every program that asks at the same moment, names the computer, and only its owner can read it", async () => {
    const file = keyFile();
    const [a, b, c] = await Promise.all([computerIdentity(file), computerIdentity(file), computerIdentity(file)]);
    expect([b.publicKey, c.publicKey]).toEqual([a.publicKey, a.publicKey]);
    expect(a.id).toBe(await computerIdOf(a.publicKey));
    expect((await computerIdentity(file)).publicKey).toBe(a.publicKey);
    expect(savedComputerId(file)).toBe(a.id);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  });
  test("a damaged key file is reported and never replaced by a new key", async () => {
    const file = keyFile();
    writeFileSync(file, "{ half");
    await expect(computerIdentity(file)).rejects.toThrow("damaged");
    expect(readFileSync(file, "utf8")).toBe("{ half");
    expect(savedComputerId(file)).toBeUndefined();
  });
});

describe("this computer as one of the account's computers", () => {
  test("a Mac is called what its owner named it; a network name that is only an address is never used", () => {
    expect(computerName("darwin", () => "Studio MacBook\n")).toBe("Studio MacBook");
    expect(computerName("linux", () => "")).not.toMatch(/^\d+(\.\d+){3}$/);
    expect(computerName("darwin", () => "")).toBeTruthy();
  });
  test("the relay address is the account's own site", () => {
    expect(relayUrlFor("https://navvied.com/")).toBe("wss://navvied.com/relay/ws");
    expect(relayUrlFor("http://127.0.0.1:8803")).toBe("ws://127.0.0.1:8803/relay/ws");
  });
  test("joining sends the name, the public key and a proof of the private one bound to this sign-in, and joining again is the same computer", async () => {
    const file = keyFile(), account = fakeAccount();
    const id = await connectThisComputer(account.send, ACCOUNT, file, "Zoe's laptop");
    const identity = await computerIdentity(file);
    expect(id).toBe(identity.id);
    expect(await connectThisComputer(account.send, ACCOUNT, file, "Zoe's laptop")).toBe(id);
    const sent = { name: "Zoe's laptop", key: identity.publicKey, proof: expect.any(String) };
    expect(account.bodies).toEqual([sent, sent]);
    for (const body of account.bodies) expect(await computerRegistrationSigned(identity.publicKey, body.proof as string, ACCOUNT.token)).toBe(true);
  });
  test("a server that refuses is told in its words, and one that no longer knows the sign-in says to sign in again", async () => {
    const account = fakeAccount();
    account.refuseConnect(422);
    await expect(connectThisComputer(account.send, ACCOUNT, keyFile(), "pc")).rejects.toThrow("refused");
    account.refuseConnect(401);
    await expect(connectThisComputer(account.send, ACCOUNT, keyFile(), "pc")).rejects.toThrow("/login");
  });
  test("leaving removes this computer from the account, and does nothing for a computer that never joined", async () => {
    const file = keyFile(), account = fakeAccount();
    await disconnectThisComputer(account.send, ACCOUNT, file);
    expect(account.calls).toEqual([]);
    const id = await connectThisComputer(account.send, ACCOUNT, file, "pc");
    await disconnectThisComputer(account.send, ACCOUNT, file);
    expect(account.calls.at(-1)).toBe(`DELETE /api/account/computers/${id}`);
  });
});

describe("following the account's devices", () => {
  test("only whole, known events are taken; anything else is passed over", () => {
    expect(computerEventOf(JSON.stringify({ t: "devices", devices: [{ key: "k", name: "n" }, { key: 1 }] }))).toEqual({ t: "devices", devices: [{ key: "k", name: "n" }] });
    expect(computerEventOf(JSON.stringify({ t: "removed", key: "k" }))).toEqual({ t: "removed", key: "k" });
    expect(computerEventOf(JSON.stringify({ t: "added", key: "k" }))).toBeUndefined();
    expect(computerEventOf(JSON.stringify({ t: "something" }))).toBeUndefined();
    expect(computerEventOf("not json")).toBeUndefined();
  });
  test("events arrive as they are pushed, a signed-out stream says so, and the answers 401 and 404 are told apart", async () => {
    const account = fakeAccount([{ key: "k1", name: "One" }]);
    const heard: ComputerEvent[] = [];
    const following = followComputer(account.send, ACCOUNT, new AbortController().signal, (e) => heard.push(e));
    await until(() => heard.length === 1);
    account.push({ t: "added", key: "k2", name: "Two" });
    account.push({ t: "signed-out" });
    account.end();
    expect(await following).toBe("signed-out");
    expect(heard.map((e) => e.t)).toEqual(["devices", "added", "signed-out"]);
    for (const [status, end] of [[401, "signed-out"], [404, "not-connected"], [500, "ended"]] as const) {
      account.refuseEvents(status);
      expect(await followComputer(account.send, ACCOUNT, new AbortController().signal, () => undefined)).toBe(end);
    }
  });
  test("a server that is full says how long to wait, and the wait is kept to, at most ten minutes, with none of its words carried to the screen", async () => {
    const full = (seconds: string) => (async () => new Response(JSON.stringify({ error: { message: "This server follows as many windows and computers as it can. Try again in a minute.", type: "rate_limited" } }), { status: 429, headers: { "content-type": "application/json", "retry-after": seconds } })) as unknown as typeof fetch;
    expect(await followComputer(full("60"), ACCOUNT, new AbortController().signal, () => undefined)).toEqual({ retryAfterMs: 60_000 });
    expect(await followComputer(full("86400"), ACCOUNT, new AbortController().signal, () => undefined)).toEqual({ retryAfterMs: MOST_RETRY_AFTER_MS });
    expect(await followComputer(full("soon"), ACCOUNT, new AbortController().signal, () => undefined)).toBe("ended");
  });
  test("a stream that says nothing at all, not even its ping, is given up on", async () => {
    const silent = (async (_: string, init: RequestInit) => new Response(new ReadableStream({ start(c) { init.signal!.addEventListener("abort", () => c.error(new Error("aborted"))); } }))) as unknown as typeof fetch;
    expect(await followComputer(silent, ACCOUNT, new AbortController().signal, () => undefined, () => undefined, 30)).toBe("ended");
  });
});
