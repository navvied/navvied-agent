import { afterAll, describe, expect, test } from "bun:test";
import { ModelSilent } from "../src/index.ts";
import { fetchModel } from "../src/providers/net.ts";

const silent = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) });
const quick = Bun.serve({ port: 0, fetch: () => new Response("ok") });
afterAll(() => { silent.stop(true); quick.stop(true); });

describe("waiting for a model to start answering", () => {
  test("a model that never answers ends the call as a silent model, named by its address", async () => {
    const err = await fetchModel(`http://127.0.0.1:${silent.port}/v1`, { method: "POST", signal: new AbortController().signal }, { firstMs: 150, gapMs: 150 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelSilent);
    expect((err as ModelSilent).host).toBe(`127.0.0.1:${silent.port}`);
    expect((err as ModelSilent).words("Sage Mini")).toBe("Sage Mini did not answer. Try again or pick another model.");
  });
  test("an answer in time is passed on untouched, and the wait does not limit the answer itself", async () => {
    const res = await fetchModel(`http://127.0.0.1:${quick.port}/`, { method: "POST", signal: new AbortController().signal }, { firstMs: 1000, gapMs: 1000 });
    expect(await res.text()).toBe("ok");
  });
  test("the person cancelling is not mistaken for a slow model", async () => {
    const stop = new AbortController();
    const pending = fetchModel(`http://127.0.0.1:${silent.port}/v1`, { method: "POST", signal: stop.signal }, { firstMs: 5000, gapMs: 5000 }).catch((e: unknown) => e);
    stop.abort();
    const err = await pending;
    expect(err).not.toBeInstanceOf(ModelSilent);
  });
});
