import { afterAll, describe, expect, test } from "bun:test";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { ChatCompletionsProvider, CUT_NOTE, EmptyAnswer, ModelSilent, ProviderError } from "../src/index.ts";
import { MAX_ATTEMPTS } from "../src/providers/retry.ts";
import type { Provider } from "../src/types.ts";
import { cleanupAll, prompt, rig } from "./helpers.ts";

afterAll(async () => { await cleanupAll(); });

describe("a model connection cut in the middle of an answer", () => {
  test("keeps what was said, and the turn goes on from there without an error", async () => {
    const r = rig((_req, n) => (n === 0 ? { cutAfter: "The cause is the init" } : { text: "binary of the wrong version." }));
    await r.turn(prompt("why does it fail"));
    expect(r.of("error")).toEqual([]);
    expect(r.text()).toContain("The cause is the init");
    expect(r.text()).toContain("binary of the wrong version.");
    const again = r.provider.requests[1]!.messages;
    expect(again.at(-2)).toMatchObject({ role: "assistant", content: "The cause is the init" });
    expect(again.at(-1)).toMatchObject({ role: "user", content: CUT_NOTE });
    r.cleanup();
  });

  test("a connection that keeps dropping ends the turn in plain words, never the network library's", async () => {
    const r = rig(() => ({ cutAfter: "part" }));
    await r.turn(prompt("go"));
    const said = r.of("error").map((e) => e.msg).join(" ");
    expect(said).toContain("was cut while it answered");
    expect(said).not.toContain("verbose");
    expect(r.provider.requests.length).toBeLessThanOrEqual(MAX_ATTEMPTS);
    r.cleanup();
  });
});

const chunk = (data: string): string => `${Buffer.byteLength(data).toString(16)}\r\n${data}\r\n`;
const said = (text: string): string => chunk(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
const HEAD = "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\n";

function modelServer(answer: (n: number, socket: Socket) => void): Promise<{ url: string; close: () => void }> {
  let n = 0;
  const server = createServer((socket) => socket.once("data", () => answer(n++, socket)));
  return new Promise((ready) => server.listen(0, "127.0.0.1", () => ready({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, close: () => server.close() })));
}

describe("what counts as a cut connection is read from the error's code, never from its words", () => {
  test("a real model server that drops the socket halfway: what was said is kept and the turn goes on", async () => {
    const server = await modelServer((n, socket) => {
      if (n === 0) { socket.write(HEAD + said("The cause is the init")); setTimeout(() => socket.destroy(), 30); return; }
      socket.end(HEAD + said(" binary of the wrong version.") + chunk("data: [DONE]\n\n") + chunk(""));
    });
    const r = rig(() => ({ text: "unused" }), { provider: new ChatCompletionsProvider({ baseUrl: server.url, model: "m" }) });
    await r.turn(prompt("why does it fail"));
    server.close();
    expect(r.of("error")).toEqual([]);
    expect(r.text()).toContain("The cause is the init");
    expect(r.text()).toContain("binary of the wrong version.");
    r.cleanup();
  });

  test("a TypeError from our own code after the model began is a bug: shown in its own words, never retried, never called a cut", async () => {
    let calls = 0;
    const bug = new TypeError("undefined is not an object (evaluating 'reply.usage.prompt')");
    const provider: Provider = { async stream(_r, _s, on) { calls++; on.text("part"); throw bug; }, async complete() { return ""; } };
    const r = rig(() => ({ text: "unused" }), { provider });
    await r.turn(prompt("go"));
    expect(calls).toBe(1);
    expect(r.of("notice").map((e) => e.msg).join(" ")).not.toContain("was cut");
    expect(r.of("error").map((e) => e.msg)).toEqual([bug.message]);
    r.cleanup();
  });

  test("an error whose words only sound like the network is a bug too", async () => {
    let calls = 0;
    const provider: Provider = { async stream(_r, _s, on) { calls++; on.text("part"); throw new Error("network socket fetch failed ECONNRESET"); }, async complete() { return ""; } };
    const r = rig(() => ({ text: "unused" }), { provider });
    await r.turn(prompt("go"));
    expect(calls).toBe(1);
    expect(r.of("error").map((e) => e.msg)).toEqual(["network socket fetch failed ECONNRESET"]);
    r.cleanup();
  });
});

describe("an error the model's server gave keeps its status", () => {
  test("a refused key is told with its status beside the words; any other failure has none", async () => {
    const refusing: Provider = { async stream() { throw new ProviderError("the model endpoint answered 401: Incorrect API key provided.", 401); }, async complete() { return ""; } };
    const r = rig(() => ({ text: "unused" }), { provider: refusing });
    await r.turn(prompt("go"));
    expect(r.of("error")).toEqual([{ ev: "error", msg: "the model endpoint answered 401: Incorrect API key provided.", status: 401, fault: "answered" }]);
    r.cleanup();
    const words: Provider = { async stream() { throw new Error("the model endpoint answered 401"); }, async complete() { return ""; } };
    const w = rig(() => ({ text: "unused" }), { provider: words });
    await w.turn(prompt("go"));
    expect(w.of("error")).toEqual([{ ev: "error", msg: "the model endpoint answered 401" }]);
    w.cleanup();
  });
});

describe("every way the model failed is told by its kind, beside the words", () => {
  const failing = (e: unknown): Provider => ({ async stream() { throw e; }, async complete() { throw e; } });
  const errorOf = async (provider: Provider) => { const r = rig(() => ({ text: "unused" }), { provider }); await r.turn(prompt("go")); const said = r.of("error"); r.cleanup(); return said; };

  test("a model server nobody listens on, an empty answer, a silent model, a used-up limit and a connection that keeps dropping", async () => {
    expect(await errorOf(new ChatCompletionsProvider({ baseUrl: "http://127.0.0.1:1/v1", model: "m" }))).toEqual([{ ev: "error", msg: "Nothing answers at http://127.0.0.1:1. Start the model server, then send again.", fault: "refused" }]);
    const [empty] = await errorOf(failing(new EmptyAnswer()));
    expect(empty).toMatchObject({ fault: "empty" });
    expect(empty!.msg).toEndWith(" sent back nothing. Try again or pick another model.");
    expect(await errorOf(failing(new ModelSilent("models.example", false)))).toMatchObject([{ fault: "silent" }]);
    expect(await errorOf(failing(new ProviderError('the model endpoint answered 429: {"error":{"message":"This session has used all it may. Start a new one."}}', 429)))).toEqual([{ ev: "error", msg: "This is not a slow-down: This session has used all it may. Start a new one. Trying again will not help.", status: 429, fault: "spent" }]);
    const cut = rig(() => ({ cutAfter: "part" }));
    await cut.turn(prompt("go"));
    expect(cut.of("error")).toMatchObject([{ fault: "dropped" }]);
    cut.cleanup();
  });

  test("a model that answered with an error of its own, with no status, is still the model's answer", async () => {
    expect(await errorOf(failing(new ProviderError("the model endpoint reported an error: something upstream")))).toEqual([{ ev: "error", msg: "the model endpoint reported an error: something upstream", fault: "answered" }]);
  });
});
