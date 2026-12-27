import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EngineEvent } from "@navvied/protocol";
import { ChatCompletionsProvider, Engine, MemorySessionStore, MessagesApiProvider, ModelSilent, OllamaProvider, ResponsesApiProvider, type EngineLogEntry, type ModelWait, type Provider } from "../src/index.ts";

const WAIT: ModelWait = { firstMs: 150, gapMs: 150 };
const FIRST_CHUNK: Record<string, string> = {
  chat: 'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
  messages: 'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hel"}}\n\n',
  responses: 'data: {"type":"response.output_text.delta","delta":"Hel"}\n\n',
  ollama: '{"message":{"role":"assistant","content":"Hel"},"done":false}\n',
};

const silent = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) });
const stalls = Bun.serve({
  port: 0,
  fetch: (req) => {
    const kind = new URL(req.url).searchParams.get("kind") ?? "chat";
    return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(FIRST_CHUNK[kind])) }), { headers: { "content-type": kind === "ollama" ? "application/x-ndjson" : "text/event-stream" } });
  },
});
afterAll(() => { silent.stop(true); stalls.stop(true); });

const base = (server: { port?: number }, kind = "chat"): string => `http://127.0.0.1:${server.port}/v1/${kind}?kind=${kind}&x=`;

async function turn(provider: Provider): Promise<{ events: EngineEvent[]; log: EngineLogEntry[] }> {
  const dir = mkdtempSync(join(tmpdir(), "navvied-silent-model-"));
  const events: EngineEvent[] = [];
  const log: EngineLogEntry[] = [];
  const engine = new Engine({ provider, cwd: dir, window: 100_000, heartbeatMs: 0, store: new MemorySessionStore(), emit: (e) => events.push(e), log: (e) => log.push(e), model: { id: "pulse", name: "Sage Mini" }, retry: { attempts: 1 } });
  try {
    engine.handle({ cmd: "prompt", text: "Hello, my secret plan", qid: "q1" });
    await engine.idle();
    return { events, log };
  } finally { engine.close(); rmSync(dir, { recursive: true, force: true }); }
}

describe("a model that never answers ends the turn in words, never in silence", () => {
  test("an endpoint that takes the connection and sends nothing ends the turn with the model's name", async () => {
    const { events, log } = await turn(new ChatCompletionsProvider({ baseUrl: `http://127.0.0.1:${silent.port}/v1`, model: "pulse-real", wait: WAIT }));
    expect(events.filter((e) => e.ev === "error")).toEqual([{ ev: "error", msg: "Sage Mini did not answer. Try again or pick another model.", fault: "silent" }]);
    expect(events.at(-1)).toEqual({ ev: "done", stop: "error" });
    expect(log.map((e) => e.at)).toEqual(["prompt", "model_call", "error", "turn_end"]);
    expect(log[1]).toMatchObject({ model: "pulse-real", host: `127.0.0.1:${silent.port}` });
  });

  test("a stream that stops partway ends the turn after what was said", async () => {
    const { events, log } = await turn(new ChatCompletionsProvider({ baseUrl: base(stalls), model: "pulse-real", wait: WAIT }));
    expect(events.filter((e) => e.ev === "text").map((e) => (e as { text: string }).text).join("")).toBe("Hel");
    expect(events.filter((e) => e.ev === "error")).toEqual([{ ev: "error", msg: "Sage Mini stopped answering. Try again or pick another model.", fault: "silent" }]);
    expect(events.at(-1)).toEqual({ ev: "done", stop: "error" });
    expect(log.map((e) => e.at)).toEqual(["prompt", "model_call", "first_token", "error", "turn_end"]);
  });

  test("the engine log names the conversation, the prompt, the model and the end, and holds no words of the conversation", async () => {
    const { events, log } = await turn(new ChatCompletionsProvider({ baseUrl: base(stalls), model: "pulse-real", apiKey: "sk-very-secret-key", wait: WAIT }));
    const conversation = (events.find((e) => e.ev === "session") as { id?: string } | undefined)?.id ?? log[0]!.conversation;
    expect(log[0]).toEqual({ at: "prompt", conversation, qid: "q1" });
    expect(log.every((e) => e.conversation === conversation)).toBe(true);
    expect(log.at(-1)).toMatchObject({ at: "turn_end", stop: "error" });
    expect((log.at(-1) as { ms: number }).ms).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(log)).not.toMatch(/Hello|secret plan|Hel"|sk-very-secret-key/);
  });
});

describe("every way of reaching a model stops waiting on a silent stream", () => {
  const made: Record<string, (url: string) => Provider> = {
    chat: (url) => new ChatCompletionsProvider({ baseUrl: url, model: "m", wait: WAIT }),
    messages: (url) => new MessagesApiProvider({ baseUrl: url, model: "m", wait: WAIT }),
    responses: (url) => new ResponsesApiProvider({ baseUrl: url, model: "m", wait: WAIT }),
    ollama: (url) => new OllamaProvider({ baseUrl: url, model: "m", contextTokens: 8000, wait: WAIT }),
  };
  for (const [kind, make] of Object.entries(made)) {
    for (const [name, server] of [["sends nothing", silent], ["stops partway", stalls]] as const) {
      test(`${kind}: an endpoint that ${name}`, async () => {
        const said: string[] = [];
        const err = await make(base(server, kind)).stream({ system: "s", messages: [{ role: "user", content: "hi" }], tools: [] }, new AbortController().signal, { text: (t) => said.push(t), thought: () => undefined, toolStarted: () => undefined }).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ModelSilent);
        expect((err as ModelSilent).started).toBe(server === stalls);
        expect(said.join("")).toBe(server === stalls ? "Hel" : "");
      });
    }
  }
});
