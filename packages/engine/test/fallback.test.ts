import { describe, expect, test } from "bun:test";
import { ChainFailed, EmptyAnswer, FallbackProvider, MAX_ATTEMPTS, ProviderError, RetryProvider, utcDay, worthAnother } from "../src/index.ts";
import { MemorySpentBook } from "../src/providers/fallback.ts";
import type { ModelReply, ModelRequest, Provider, StreamHandlers } from "../src/index.ts";

const on: StreamHandlers = { text() {}, thought() {}, toolStarted() {} };
const req = { system: "s", messages: [], tools: [] };
const ok = (text: string): Provider => ({ async stream(_r, _s, h) { h.text(text); return { content: text, calls: [], finish: "stop" } as ModelReply; }, async complete() { return text; } });
const down = (status?: number): Provider => ({ async stream() { throw new ProviderError("nope", status); }, async complete() { throw new ProviderError("nope", status); } });

describe("which failures are worth another model", () => {
  test("an unreachable or overloaded model is, a wrong key or a bad request is not", () => {
    expect(worthAnother(new ProviderError("x"))).toBe(true);
    for (const s of [408, 429, 500, 502, 503]) expect(worthAnother(new ProviderError("x", s))).toBe(true);
    for (const s of [400, 401, 403, 404]) expect(worthAnother(new ProviderError("x", s))).toBe(false);
    expect(worthAnother(Object.assign(new TypeError("ECONNRESET: The socket connection was closed unexpectedly."), { code: "ECONNRESET" }))).toBe(true);
    expect(worthAnother(Object.assign(new TypeError("ECONNREFUSED: Unable to connect."), { code: "ECONNREFUSED" }))).toBe(true);
    expect(worthAnother(new TypeError("fetch failed", { cause: Object.assign(new Error("connect timeout"), { code: "UND_ERR_CONNECT_TIMEOUT" }) }))).toBe(true);
    expect(worthAnother(new Error("something in our own code"))).toBe(false);
    expect(worthAnother(new TypeError("undefined is not an object (evaluating 'reply.usage')"))).toBe(false);
    expect(worthAnother(new TypeError("fetch failed"))).toBe(false);
    expect(worthAnother(new Error("network socket ECONNRESET"))).toBe(false);
  });
});

/** The tries before the next model are made at once here: how they are spaced is tested with the retry itself. */
const instant = { sleep: async () => undefined };

describe("a chain of models", () => {
  test("the next one answers when the first cannot be reached, and the person is told once", async () => {
    const told: string[] = [];
    const chain = new FallbackProvider([{ id: "Main", name: "Main", provider: down(503) }, { id: "Backup", name: "Backup", provider: ok("from backup") }], (m) => told.push(m), instant);
    expect((await chain.stream(req, new AbortController().signal, on)).content).toBe("from backup");
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("Main");
    expect(told[0]).toContain("Backup");
    expect(await chain.complete("s", "u", new AbortController().signal)).toBe("from backup");
  });
  test("a wrong key is reported as it is, not hidden by another model", async () => {
    const chain = new FallbackProvider([{ id: "Main", name: "Main", provider: down(401) }, { id: "Backup", name: "Backup", provider: ok("x") }]);
    await expect(chain.stream(req, new AbortController().signal, on)).rejects.toThrow("nope");
  });
  test("a model that failed after it started answering is not replaced halfway", async () => {
    const halfway: Provider = { async stream(_r, _s, h) { h.text("par"); throw new ProviderError("cut", 502); }, async complete() { return ""; } };
    const chain = new FallbackProvider([{ id: "Main", name: "Main", provider: halfway }, { id: "Backup", name: "Backup", provider: ok("whole") }]);
    await expect(chain.stream(req, new AbortController().signal, on)).rejects.toThrow("cut");
  });
  test("when every model fails the last failure is shown, and a cancel stops the chain", async () => {
    const all = new FallbackProvider([{ id: "A", name: "A", provider: down(500) }, { id: "B", name: "B", provider: down(502) }], undefined, instant);
    await expect(all.stream(req, new AbortController().signal, on)).rejects.toThrow("nope");
    const stop = new AbortController(); stop.abort();
    const cancelled = new FallbackProvider([{ id: "A", name: "A", provider: down(500) }, { id: "B", name: "B", provider: ok("x") }], undefined, instant);
    await expect(cancelled.stream(req, stop.signal, on)).rejects.toThrow("nope");
  });
});

const refusing = (type: string, message: string): Provider & { calls: number } => {
  const p = { calls: 0, async stream(): Promise<ModelReply> { p.calls++; throw new ProviderError(`the model endpoint answered 429: {"error":{"type":"${type}","message":"${message}"}}`, 429); }, async complete(): Promise<string> { p.calls++; throw new ProviderError(`${type}: ${message}`, 429); } };
  return p;
};
const counted = (provider: Provider): Provider & { calls: number } => {
  const p = { calls: 0, async stream(r: ModelRequest, s: AbortSignal, h: StreamHandlers) { p.calls++; return provider.stream(r, s, h); }, async complete(a: string, b: string, s: AbortSignal) { p.calls++; return provider.complete(a, b, s); } };
  return p;
};

describe("a model whose limit for today is used up", () => {
  const spent = (): Provider & { calls: number } => refusing("model_limit", "Today's limit for this model is used up.");

  test("the next allowed model takes over by itself, the person is told in one line, and the spent one is skipped until the server's next day", async () => {
    const told: string[] = [];
    let day = "2026-12-26";
    const first = spent();
    const book = new MemorySpentBook();
    const chain = new FallbackProvider([{ id: "Raphael", name: "Raphael", provider: first }, { id: "Jarvis", name: "Jarvis", provider: ok("from Jarvis") }], (m) => told.push(m), { ...instant, today: () => day, spent: book });
    expect((await chain.stream(req, new AbortController().signal, on)).content).toBe("from Jarvis");
    expect((await chain.stream(req, new AbortController().signal, on)).content).toBe("from Jarvis");
    expect(told).toEqual(["Switched to Jarvis: today's limit for Raphael is used up."]);
    expect(first.calls).toBe(1);
    expect(book.spentOn("Raphael")).toBe("2026-12-26");
    const again = new FallbackProvider([{ id: "Raphael", name: "Raphael", provider: first }, { id: "Jarvis", name: "Jarvis", provider: ok("from Jarvis") }], undefined, { ...instant, today: () => day, spent: book });
    await again.stream(req, new AbortController().signal, on);
    expect(first.calls, "a new chain with the same book (a restart) still skips it").toBe(1);
    day = "2026-12-27";
    await chain.stream(req, new AbortController().signal, on);
    expect(first.calls).toBe(2);
  });

  test("the day is the server's: UTC", () => {
    expect(utcDay(new Date("2026-12-26T23:30:00-05:00"))).toBe("2026-12-27");
  });

  test("a limit of the whole account or session is said as it is: no other model is tried, nothing is marked, nothing is announced", async () => {
    for (const [type, message] of [["daily_limit", "Today's limit for this account is used up."], ["budget_exhausted", "This session has used all it may. Start a new one."]] as const) {
      const told: string[] = [];
      const book = new MemorySpentBook();
      const next = counted(ok("x"));
      const chain = new FallbackProvider([{ id: "Raphael", name: "Raphael", provider: refusing(type, message) }, { id: "Jarvis", name: "Jarvis", provider: next }], (m) => told.push(m), { ...instant, spent: book });
      await expect(chain.stream(req, new AbortController().signal, on)).rejects.toThrow("Trying again will not help.");
      expect(next.calls).toBe(0);
      expect(told).toEqual([]);
      expect(book.spentOn("Raphael")).toBeUndefined();
    }
  });

  test("with no other model the limit is said as it is", async () => {
    const chain = new FallbackProvider([{ id: "Raphael", name: "Raphael", provider: spent() }], undefined, instant);
    await expect(chain.stream(req, new AbortController().signal, on)).rejects.toThrow("Trying again will not help.");
  });

  test("the lines name the model that answered, in the order the others failed", async () => {
    const told: string[] = [];
    const chain = new FallbackProvider([{ id: "A", name: "A", provider: spent() }, { id: "B", name: "B", provider: down(503) }, { id: "C", name: "C", provider: ok("from C") }], (m) => told.push(m), { ...instant, attempts: 1 });
    expect((await chain.stream(req, new AbortController().signal, on)).content).toBe("from C");
    expect(told).toEqual(["Switched to C: today's limit for A is used up.", "B could not be reached (nope). Using C for this message."]);
  });
});

describe("an empty answer and the next model", () => {
  const empty = (): Provider => ({ async stream() { return { content: "", calls: [], finish: "stop" } as ModelReply; }, async complete() { throw new EmptyAnswer(); } });

  test("on the person's own metered key it never moves to another model: the line shows after one call", async () => {
    const told: string[] = [];
    const first = counted(empty());
    const next = counted(ok("x"));
    const chain = new FallbackProvider([{ id: "Paid", name: "Paid", provider: new RetryProvider(first, { ...instant, billing: "metered" }) }, { id: "Other", name: "Other", provider: next }], (m) => told.push(m));
    await expect(chain.stream(req, new AbortController().signal, on)).rejects.toBeInstanceOf(EmptyAnswer);
    expect(first.calls).toBe(1);
    expect(next.calls).toBe(0);
    expect(told).toEqual([]);
  });

  test("elsewhere it moves on after the quiet tries, said as sent back nothing, not as could not be reached", async () => {
    const told: string[] = [];
    const chain = new FallbackProvider([{ id: "Local", name: "Local", provider: new RetryProvider(empty(), { ...instant, billing: "free" }) }, { id: "Other", name: "Other", provider: ok("x") }], (m) => told.push(m));
    expect((await chain.stream(req, new AbortController().signal, on)).content).toBe("x");
    expect(told).toEqual(["Local sent back nothing. Using Other for this message."]);
  });
});

describe("a chain that fails everywhere", () => {
  test("the one final line names the last failure and every model tried before it", async () => {
    const told: string[] = [];
    const chain = new FallbackProvider([{ id: "a-id", name: "Alpha", provider: refusing("model_limit", "Today's limit for this model is used up.") }, { id: "b-id", name: "Beta", provider: down(503) }, { id: "c-id", name: "Gamma", provider: { async stream() { return { content: "", calls: [], finish: "stop" } as ModelReply; }, async complete() { return ""; } } }], (m) => told.push(m), { ...instant, attempts: 1, billing: "free" });
    const failed = await chain.stream(req, new AbortController().signal, on).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(ChainFailed);
    expect((failed as Error).message).toBe("Gamma sent back nothing. Try again or pick another model. Also tried: Alpha (today's limit is used up), Beta (could not be reached).");
    expect((failed as ChainFailed).fault).toBe("empty");
    expect(told).toEqual([]);
  });

  test("the spent mark is kept by the model's id, never by its name or place in the chain", async () => {
    const book = new MemorySpentBook();
    const chain = new FallbackProvider([{ id: "raphael-sage", name: "Sage", provider: refusing("model_limit", "used up") }, { id: "jarvis", name: "Sage", provider: ok("x") }], undefined, { ...instant, spent: book });
    await chain.stream(req, new AbortController().signal, on);
    expect(book.spentOn("raphael-sage")).toBeDefined();
    expect(book.spentOn("jarvis")).toBeUndefined();
    expect(book.spentOn("Sage")).toBeUndefined();
  });
});

describe("one budget of tries for a whole message", () => {
  test("every model of the chain shares it: the tries never add up to more than the most for one message", async () => {
    const a = counted(down(503)), b = counted(down(503));
    const chain = new FallbackProvider([{ id: "A", name: "A", provider: a }, { id: "B", name: "B", provider: b }], undefined, { sleep: async () => undefined, random: () => 0.5 });
    await expect(chain.stream(req, new AbortController().signal, on)).rejects.toThrow("nope");
    expect(a.calls + b.calls).toBe(MAX_ATTEMPTS + 1);
    expect(b.calls).toBe(1);
  });
});
