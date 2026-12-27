import { describe, expect, test } from "bun:test";
import { createServer, type AddressInfo } from "node:net";
import { ChatCompletionsProvider, EmptyAnswer, ProviderError, type Provider } from "@navvied/engine";
import { probeService } from "../src/model-probe.ts";

const failing = (e: unknown): Provider => ({ async stream() { throw e; }, async complete() { throw e; } });
const UNREACHED = "Could not reach the model. Check that it is running, and your internet connection.";

describe("checking a model service", () => {
  test("a connection the network cut is told in plain words, read from the error's code", async () => {
    expect(await probeService(failing(Object.assign(new TypeError("ECONNRESET: The socket connection was closed unexpectedly."), { code: "ECONNRESET" })))).toEqual({ ok: false, said: UNREACHED });
  });

  test("a real model server that drops the socket is the same plain words", async () => {
    const server = createServer((socket) => socket.once("data", () => socket.destroy()));
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    const probe = await probeService(new ChatCompletionsProvider({ baseUrl: url, model: "m" }));
    server.close();
    expect(probe).toEqual({ ok: false, said: UNREACHED });
  });

  test("a key the model's server turned down is read from the error's status, never from its words", async () => {
    expect(await probeService(failing(new ProviderError("the model endpoint answered 401: Incorrect API key provided.", 401)))).toEqual({ ok: false, said: "The model did not accept the key it was given. Check it, or run /model to connect a different one." });
    expect(await probeService(failing(new Error("the model endpoint answered 401")))).toEqual({ ok: false, said: "The model endpoint answered 401" });
  });

  test("an empty answer is read from its kind", async () => {
    expect(await probeService(failing(new EmptyAnswer()))).toEqual({ ok: false, said: "The model sent back nothing. Try again or pick another model." });
  });

  test("a bug of our own, or words that only sound like the network, are shown as they are", async () => {
    expect(await probeService(failing(new TypeError("undefined is not an object (evaluating 'json.choices')")))).toEqual({ ok: false, said: "Undefined is not an object (evaluating 'json.choices')" });
    expect(await probeService(failing(new Error("fetch failed")))).toEqual({ ok: false, said: "Fetch failed" });
  });
});
