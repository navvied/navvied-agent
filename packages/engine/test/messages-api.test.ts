import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { MessagesApiProvider, ProviderError, toMessagesWire } from "../src/index.ts";
import type { Message, ModelRequest, StreamHandlers } from "../src/index.ts";

interface Seen { path: string; headers: Headers; body: any }
let server: ReturnType<typeof Bun.serve>;
let seen: Seen[] = [];
let respond: (req: Request, body: any) => Response = () => new Response("not set", { status: 500 });

const sse = (events: object[]): Response =>
  new Response(events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });

beforeAll(() => {
  server = Bun.serve({ port: 0, async fetch(req) {
    const body = await req.json();
    seen.push({ path: new URL(req.url).pathname, headers: req.headers, body });
    return respond(req, body);
  } });
});
afterAll(() => server.stop(true));

const provider = (extra = {}) => new MessagesApiProvider({ baseUrl: `http://127.0.0.1:${server.port}/v1`, model: "test-model", apiKey: "sk-test-key", ...extra });
const request = (over: Partial<ModelRequest> = {}): ModelRequest => ({ system: "be brief", messages: [{ role: "user", content: "hello" }], tools: [], ...over });
const handlers = () => {
  const got = { text: "", thought: "", started: [] as string[] };
  const on: StreamHandlers = { text: (d) => { got.text += d; }, thought: (d) => { got.thought += d; }, toolStarted: (id, name) => { got.started.push(`${id}:${name}`); } };
  return { got, on };
};

describe("the conversation as the messages API wants it", () => {
  test("a tool call is a block in the assistant's message and its results travel together in the user's next message", () => {
    const messages: Message[] = [
      { role: "user", content: "read two files" },
      { role: "assistant", content: "On it.", toolCalls: [{ id: "t1", name: "Read", arguments: '{"file_path":"a.ts"}' }, { id: "t2", name: "Read", arguments: '{"file_path":"b.ts"}' }] },
      { role: "tool", toolCallId: "t1", content: "A" },
      { role: "tool", toolCallId: "t2", content: "B" },
      { role: "user", content: "and then?" },
    ];
    expect(toMessagesWire(messages)).toEqual([
      { role: "user", content: [{ type: "text", text: "read two files" }] },
      { role: "assistant", content: [{ type: "text", text: "On it." }, { type: "tool_use", id: "t1", name: "Read", input: { file_path: "a.ts" } }, { type: "tool_use", id: "t2", name: "Read", input: { file_path: "b.ts" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "A" }, { type: "tool_result", tool_use_id: "t2", content: "B" }, { type: "text", text: "and then?" }] },
    ]);
  });

  test("images become base64 sources, empty messages are dropped, and an empty tool result still says something", () => {
    const wire = toMessagesWire([
      { role: "user", content: [{ type: "text", text: "what is this" }, { type: "image", mime: "image/png", data: "AAAA" }] },
      { role: "assistant", content: "" },
      { role: "assistant", toolCalls: [{ id: "t", name: "Bash", arguments: "{}" }] },
      { role: "tool", toolCallId: "t", content: "" },
    ]);
    expect(wire[0]!.content).toEqual([{ type: "text", text: "what is this" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }]);
    expect(wire).toHaveLength(3);
    expect(wire[2]!.content).toEqual([{ type: "tool_result", tool_use_id: "t", content: "(no output)" }]);
  });

  test("tool arguments a small model got slightly wrong are repaired, and hopeless ones become an empty object", () => {
    const wire = toMessagesWire([
      { role: "assistant", toolCalls: [{ id: "a", name: "Read", arguments: "{file_path:'a.ts',}" }, { id: "b", name: "Read", arguments: "not json" }] },
    ]);
    expect(wire[0]!.content).toEqual([{ type: "tool_use", id: "a", name: "Read", input: { file_path: "a.ts" } }, { type: "tool_use", id: "b", name: "Read", input: {} }]);
  });
});

describe("streaming from the messages API", () => {
  test("text arrives as it is written, with the usage counted, and the request carries the key, the version and the tools", async () => {
    seen = [];
    respond = () => sse([
      { type: "message_start", message: { usage: { input_tokens: 25, cache_read_input_tokens: 5, output_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hel" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "lo" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 7 } },
      { type: "message_stop" },
    ]);
    const { got, on } = handlers();
    const reply = await provider().stream(request({ tools: [{ name: "Read", description: "Read a file", parameters: { type: "object", properties: {} } }] }), new AbortController().signal, on);
    expect(got.text).toBe("Hello");
    expect(reply).toMatchObject({ content: "Hello", finish: "end_turn", calls: [], usage: { prompt: 30, completion: 7, cacheRead: 5 } });
    const s = seen[0]!;
    expect(s.path).toBe("/v1/messages");
    expect(s.headers.get("x-api-key")).toBe("sk-test-key");
    expect(s.headers.get("anthropic-version")).toBe("2023-06-01");
    expect(s.body).toMatchObject({ model: "test-model", stream: true, max_tokens: 128_000, system: [{ type: "text", text: "be brief" }], messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }], tools: [{ name: "Read", description: "Read a file", input_schema: { type: "object", properties: {} } }] });
  });

  test("a tool call arrives in pieces and is put together; the tool is announced as soon as it is named; reasoning is passed on", async () => {
    respond = () => sse([
      { type: "message_start", message: { usage: { input_tokens: 10 } } },
      { type: "content_block_start", index: 0, content_block: { type: "thinking" } },
      { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "I should read it." } },
      { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "Read" } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"file_' } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: 'path":"a.ts"}' } },
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 20 } },
    ]);
    const { got, on } = handlers();
    const reply = await provider().stream(request(), new AbortController().signal, on);
    expect(got.thought).toBe("I should read it.");
    expect(got.started).toEqual(["toolu_1:Read"]);
    expect(reply.calls).toEqual([{ id: "toolu_1", name: "Read", arguments: '{"file_path":"a.ts"}' }]);
    expect(reply.finish).toBe("tool_use");
  });

  test("a refused request says why in the words of the service, and carries the status", async () => {
    respond = () => new Response(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }), { status: 401 });
    const error = await provider().stream(request(), new AbortController().signal, handlers().on).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).message).toBe("the model endpoint answered 401: invalid x-api-key");
    expect((error as ProviderError).status).toBe(401);
  });

  test("an error in the middle of the stream is raised, not swallowed", async () => {
    respond = () => sse([{ type: "message_start", message: { usage: {} } }, { type: "error", error: { message: "Overloaded" } }]);
    await expect(provider().stream(request(), new AbortController().signal, handlers().on)).rejects.toThrow(/Overloaded/);
  });

  test("stopping the turn aborts the request", async () => {
    respond = () => new Response(new ReadableStream({ start() {} }), { headers: { "content-type": "text/event-stream" } });
    const controller = new AbortController();
    const pending = provider().stream(request(), controller.signal, handlers().on);
    setTimeout(() => controller.abort(), 30);
    await expect(pending).rejects.toBeDefined();
  });

  test("the model's real limit is asked for: one that refuses is asked again with the number it names, and is asked for that from then on", async () => {
    seen = [];
    respond = () => (seen.at(-1)!.body.max_tokens > 64_000 ? new Response(JSON.stringify({ error: { message: "max_tokens: 128000 > 64000, which is the maximum allowed number of output tokens for learns" } }), { status: 400 }) : sse([{ type: "message_stop" }]));
    for (let i = 0; i < 2; i++) await provider({ model: "learns" }).stream(request(), new AbortController().signal, handlers().on);
    expect(seen.map((s) => s.body.max_tokens)).toEqual([128_000, 64_000, 64_000]);
  });

  test("each way a service says the answer asked for is too long leads to one it accepts; another refusal is raised at once", async () => {
    const ways: [string, number, number][] = [["max_tokens is too large: 128000. This model supports at most 4096 completion tokens", 400, 4_096], ["Requires more credits, or fewer max_tokens. You requested up to 128000 tokens, but can only afford 2,500", 402, 2_500], ["max_tokens must be in [1, 8192]", 400, 8_192], ["invalid max_tokens", 400, 32_000], ["input length and `max_tokens` exceed context limit: 100000 + 128000 > 200000", 400, 98_976]];
    for (const [i, [message, status, fits]] of ways.entries()) {
      respond = () => (seen.at(-1)!.body.max_tokens > fits ? new Response(JSON.stringify({ error: { message } }), { status }) : sse([{ type: "message_stop" }]));
      seen = [];
      await provider({ model: `way-${i}` }).stream(request(), new AbortController().signal, handlers().on);
      expect([message, seen.at(-1)!.body.max_tokens]).toEqual([message, fits]);
    }
    seen = [];
    respond = () => new Response(JSON.stringify({ error: { message: "messages: roles must alternate" } }), { status: 400 });
    await expect(provider({ model: "other" }).stream(request(), new AbortController().signal, handlers().on)).rejects.toThrow("roles must alternate");
    expect(seen.length).toBe(1);
  });

  test("the answer and the request fit the model's window together, and a picture is not counted as text", async () => {
    seen = [];
    respond = () => sse([{ type: "message_stop" }]);
    const ask = (content: Message["content"]) => provider({ model: "windowed", window: 100_000 }).stream(request({ messages: [{ role: "user", content }] }), new AbortController().signal, handlers().on);
    await ask("word ".repeat(36_000));
    await ask([{ type: "image", mime: "image/png", data: "A".repeat(900_000) }]);
    await ask("word ".repeat(80_000));
    const asked = seen.map((s) => s.body.max_tokens as number);
    expect(asked[0]).toBeGreaterThan(40_000);
    expect(asked[0]).toBeLessThan(50_000);
    expect(asked[1]).toBeGreaterThan(95_000);
    expect(asked[2]).toBe(8_192);
  });

  test("the limit on one answer can be set", async () => {
    seen = [];
    respond = () => sse([{ type: "message_stop" }]);
    await provider({ maxTokens: 1000 }).stream(request(), new AbortController().signal, handlers().on);
    expect(seen[0]!.body.max_tokens).toBe(1000);
  });
});

describe("caching the part of the request that does not change", () => {
  const tools = [{ name: "Read", description: "Read a file", parameters: { type: "object", properties: {} } }, { name: "Bash", description: "Run a command", parameters: { type: "object", properties: {} } }];
  const first: Message[] = [
    { role: "user", content: "read a.ts" },
    { role: "assistant", toolCalls: [{ id: "t1", name: "Read", arguments: '{"file_path":"a.ts"}' }] },
    { role: "tool", toolCallId: "t1", content: "A" },
  ];
  const second: Message[] = [...first, { role: "assistant", content: "It holds A." }, { role: "user", content: "and b.ts?" }];
  const marked = (body: any): string[] => [
    ...(body.tools ?? []).flatMap((t: any, i: number) => (t.cache_control ? [`tool ${i}`] : [])),
    ...(Array.isArray(body.system) ? body.system : []).flatMap((b: any, i: number) => (b.cache_control ? [`system ${i}`] : [])),
    ...body.messages.flatMap((m: any, i: number) => m.content.flatMap((b: any, j: number) => (b.cache_control ? [`message ${i}.${j}`] : []))),
  ];
  const unmarked = (body: any): any => JSON.parse(JSON.stringify(body, (key, value) => (key === "cache_control" ? undefined : value)));
  const send = async (messages: Message[], over: Partial<ModelRequest> = {}): Promise<any> => {
    respond = () => sse([{ type: "message_stop" }]);
    seen = [];
    await provider().stream(request({ messages, tools, ...over }), new AbortController().signal, handlers().on);
    return seen[0]!.body;
  };

  test("the tools, the system text, the newest message and the user message before it carry a breakpoint, within the limit of four", async () => {
    const body = await send(second);
    expect(marked(body)).toEqual(["tool 1", "system 0", "message 2.0", "message 4.0"]);
    for (const b of [body.tools[1], body.system[0], body.messages[2].content[0], body.messages[4].content[0]]) expect(b.cache_control).toEqual({ type: "ephemeral" });
  });

  test("the next turn puts a breakpoint exactly where the last one ended, so it reads what the last one wrote", async () => {
    const before = await send(first);
    const after = await send(second);
    expect(marked(before)).toContain("message 2.0");
    expect(marked(after)).toContain("message 2.0");
    expect(JSON.stringify(unmarked(after).messages.slice(0, before.messages.length))).toBe(JSON.stringify(unmarked(before).messages));
    expect(JSON.stringify(after.tools)).toBe(JSON.stringify(before.tools));
    expect(JSON.stringify(after.system)).toBe(JSON.stringify(before.system));
  });

  test("the model is told exactly what it was told before: only the markers are added", async () => {
    const body = await send(second);
    expect(unmarked(body)).toMatchObject({ system: [{ type: "text", text: "be brief" }], messages: toMessagesWire(second), tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) });
    expect(unmarked(body).system).toEqual([{ type: "text", text: "be brief" }]);
  });

  test("a first message alone, no tools and no system text still stay within the limit and mark nothing empty", async () => {
    const body = await send([{ role: "user", content: "hello" }], { tools: [], system: "" });
    expect(marked(body)).toEqual(["message 0.0"]);
    expect(body.system).toBeUndefined();
    expect(body.tools).toBeUndefined();
  });

  test("a sign-in that puts its own text first keeps the breakpoint on the system text, and the total stays within four", async () => {
    respond = () => sse([{ type: "message_stop" }]);
    seen = [];
    const creds = { headers: async () => ({ authorization: "Bearer login" }), body: (b: Record<string, unknown>) => ({ ...b, system: [{ type: "text", text: "identity" }, ...(b.system as object[])] }) };
    await provider({ credentials: creds }).stream(request({ messages: second, tools }), new AbortController().signal, handlers().on);
    const body = seen[0]!.body;
    expect(body.system).toEqual([{ type: "text", text: "identity" }, { type: "text", text: "be brief", cache_control: { type: "ephemeral" } }]);
    expect(marked(body)).toHaveLength(4);
  });

  test("the tokens read from the cache and written to it are counted apart, and still in the size of the prompt", async () => {
    respond = () => sse([
      { type: "message_start", message: { usage: { input_tokens: 20, cache_read_input_tokens: 900, cache_creation_input_tokens: 80, output_tokens: 1 } } },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } },
    ]);
    const reply = await provider().stream(request(), new AbortController().signal, handlers().on);
    expect(reply.usage).toEqual({ prompt: 1000, completion: 4, cacheRead: 900, cacheWrite: 80 });
  });
});

describe("a short answer for summarising", () => {
  test("it returns the text, and an empty answer is an error", async () => {
    respond = () => sse([{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "A summary." } }, { type: "message_stop" }]);
    expect(await provider().complete("sum up", "long text", new AbortController().signal)).toBe("A summary.");
    expect(seen.at(-1)!.body).toMatchObject({ system: "sum up", messages: [{ role: "user", content: "long text" }] });
    respond = () => sse([{ type: "message_stop" }]);
    await expect(provider().complete("s", "u", new AbortController().signal)).rejects.toThrow(/empty answer/);
  });
});
