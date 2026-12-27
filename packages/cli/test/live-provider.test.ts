import { describe, expect, test } from "bun:test";
import type { Provider } from "@navvied/engine";
import type { ResolvedModel } from "../src/config.ts";
import { LiveProvider } from "../src/live-provider.ts";
import { loadConfig, resolveModel } from "../src/config.ts";
import { billingNow, serviceOf } from "../src/create.ts";
import { writeAccount } from "../src/account.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const model = (apiKey: string, window = 1000): ResolvedModel => ({ name: "m", window, small: false, provider: { baseUrl: "https://x.test", model: "m", apiKey } });
const reply = { content: "ok", calls: [], finish: "stop" };

function fixture() {
  let now: { ok: true; value: ResolvedModel } | { ok: false; error: string } = { ok: true, value: model("k1") };
  const built: string[] = [];
  const seen: string[] = [];
  const live = new LiveProvider(() => now, (m) => { built.push(m.provider!.apiKey!); return { stream: async () => { seen.push(m.provider!.apiKey!); return reply; }, complete: async () => { seen.push(m.provider!.apiKey!); return "done"; } } satisfies Provider; }, model("k1"));
  const ask = () => live.stream({ system: "s", messages: [], tools: [] }, new AbortController().signal, { text() {}, thought() {}, toolStarted() {} });
  return { live, ask, seen, built, set: (n: typeof now) => { now = n; } };
}

describe("a model resolved at every request", () => {
  test("the same key builds the service once, and a new key is the one the next request carries", async () => {
    const f = fixture();
    await f.ask(); await f.ask();
    expect(f.built).toEqual(["k1"]);
    f.set({ ok: true, value: model("k2") });
    await f.ask();
    await f.live.complete("s", "u", new AbortController().signal);
    expect(f.seen).toEqual(["k1", "k1", "k2", "k2"]);
    expect(f.built).toEqual(["k1", "k2"]);
  });

  test("when it can no longer be resolved the request is refused in the words of the refusal, with the status that is not tried again, and nothing is sent", async () => {
    const f = fixture();
    await f.ask();
    f.set({ ok: false, error: "Add a key for X first." });
    const failed = await f.ask().catch((e: Error & { status?: number }) => e);
    expect(failed).toMatchObject({ message: "Add a key for X first.", status: 401 });
    expect(await f.live.complete("s", "u", new AbortController().signal).catch((e: Error) => e.message)).toBe("Add a key for X first.");
    expect(f.seen).toEqual(["k1"]);
    f.set({ ok: true, value: model("k3") });
    await f.ask();
    expect(f.seen).toEqual(["k1", "k3"]);
  });

  test("it reads PDFs when the model does", () => {
    const f = new LiveProvider(() => ({ ok: true, value: model("k") }), () => ({ stream: async () => reply, complete: async () => "" }), { ...model("k"), pdf: true });
    expect(f.readsPdf).toBe(true);
  });
});

describe("what a model costs is decided again at every request", () => {
  test("a live model is built again from its new settings when they change", async () => {
    const dir = mkdtempSync(join(tmpdir(), "navvied-live-"));
    try {
      const path = join(dir, "config.json");
      const save = (key: string) => writeFileSync(path, JSON.stringify({ models: { m: { provider: "deepseek", model: "x", window: 64000 } }, providers: { deepseek: { key } } }));
      save("sk-first");
      const env = { HOME: dir, XDG_CONFIG_HOME: dir, XDG_STATE_HOME: dir };
      const loaded = loadConfig(path, env);
      if (!loaded.ok) throw new Error(loaded.error);
      const first = resolveModel("m", loaded.value, env, path);
      if (!first.ok) throw new Error(first.error);
      const seen: (string | undefined)[] = [];
      const live = serviceOf("m", first.value, loaded.value, env, path, (_made, m) => { seen.push(m.provider?.apiKey); return { stream: async () => reply, complete: async () => "" }; });
      expect(live.retries).toBe(true);
      const ask = () => live.stream({ system: "s", messages: [], tools: [] }, new AbortController().signal, { text() {}, thought() {}, toolStarted() {} });
      await ask();
      save("sk-second");
      await ask();
      expect(seen).toEqual(["sk-first", "sk-second"]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("the account's server, a web proxy and a route each change it on the next request, with nothing rebuilt", () => {
    const dir = mkdtempSync(join(tmpdir(), "navvied-billing-"));
    try {
      const path = join(dir, "config.json"), accountFile = join(dir, "account.json");
      const env = { HOME: dir, XDG_CONFIG_HOME: dir, XDG_STATE_HOME: dir };
      const at = { env, path, accountFile, sandboxed: false };
      const hosted: ResolvedModel = { name: "navvied-sage", window: 32000, small: false, provider: { baseUrl: "https://staging.example.test/v1", model: "sage", apiKey: "nv_token" } };
      writeFileSync(path, JSON.stringify({ models: { "navvied-sage": { baseUrl: "https://staging.example.test/v1", model: "sage", apiKey: "nv_token", catalog: "sage" } } }));
      expect(billingNow(hosted, at)).toBe("metered");
      writeAccount(accountFile, { server: "https://staging.example.test", token: "nv_token", email: "a@b.c" });
      expect(billingNow(hosted, at)).toBe("capped");
      const local: ResolvedModel = { name: "here", window: 8000, small: true, provider: { baseUrl: "http://127.0.0.1:8080/v1", model: "q" } };
      const entry = { baseUrl: "http://127.0.0.1:8080/v1", model: "q", local: { repo: "r", file: "f.gguf", window: 8000 } };
      writeFileSync(path, JSON.stringify({ models: { here: entry } }));
      expect(billingNow(local, at)).toBe("free");
      writeFileSync(path, JSON.stringify({ models: { here: { ...entry, route: { api: "chat", base: "https://paid.example.test/v1" } } } }));
      expect(billingNow(local, at)).toBe("metered");
      writeFileSync(path, JSON.stringify({ models: { here: entry }, webProxy: { url: "https://proxy.example.test", token: "t" } }));
      expect(billingNow(local, at)).toBe("metered");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
