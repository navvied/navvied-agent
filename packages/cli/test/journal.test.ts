import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { partsToSend } from "@navvied/protocol";
import { Journal, messagesOf, withQids } from "../src/journal.ts";
import { createHub } from "../src/commands/hub.ts";
import { fakeIO, remove, startMockModel, tempDir, until } from "./helpers.ts";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(() => { mock.stop(); dirs.forEach(remove); });

describe("what the journal keeps of what the person said", () => {
  test("a message keeps the id it was sent with, an answer and a tool have none, and an id that is not safe to keep is left out", () => {
    const dir = tempDir();
    dirs.push(dir);
    const j = new Journal(dir);
    j.record({ ev: "session", id: "s1" } as never);
    j.record({ ev: "user", qid: "q1", text: "first" });
    j.record({ ev: "text", text: "an answer" });
    j.record({ ev: "user", qid: "../x", text: "second" });
    j.record({ ev: "done", stop: "end_turn" });
    expect(j.items("s1")).toEqual([{ k: "user", text: "first", qid: "q1" }, { k: "assistant", text: "an answer" }, { k: "user", text: "second" }]);
  });
});

describe("the whole conversation, paged back to its first message", () => {
  const fill = (j: Journal, n: number, size: number): void => {
    j.record({ ev: "session", id: "long" } as never);
    for (let i = 0; i < n; i++) { j.record({ ev: "user", qid: `q${i}`, text: `${i} ${"x".repeat(size)}` }); j.record({ ev: "done", stop: "end_turn" }); }
  };

  test("every item is kept, each text whole", () => {
    const dir = tempDir();
    dirs.push(dir);
    const j = new Journal(dir);
    fill(j, 500, 5000);
    const items = new Journal(dir).items("long")!;
    expect(items).toHaveLength(500);
    expect(items[0]!.text).toBe(`0 ${"x".repeat(5000)}`);
    expect(items.every((i) => i.text.length > 5000)).toBe(true);
  });

  test("a page is the newest items before a place, with where it starts, until the first one", () => {
    const dir = tempDir();
    dirs.push(dir);
    const j = new Journal(dir);
    fill(j, 500, 10);
    const last = j.page("long");
    expect(last.from).toBe(300);
    expect(last.items).toHaveLength(200);
    expect(last.items.at(-1)!.qid).toBe("q499");
    const seen = [...last.items];
    for (let before = last.from; before > 0;) { const p = j.page("long", before, 200); seen.unshift(...p.items); before = p.from; }
    expect(seen.map((i) => i.qid)).toEqual(Array.from({ length: 500 }, (_, i) => `q${i}`));
    expect(j.page("long", 0)).toEqual({ from: 0, items: [] });
    expect(j.page("unknown")).toEqual({ from: 0, items: [] });
  });

  test("a page stops at its size in characters, but always holds one item", () => {
    const dir = tempDir();
    dirs.push(dir);
    const j = new Journal(dir);
    fill(j, 3, 3_000_000);
    expect(j.page("long").items).toHaveLength(1);
    expect(j.page("long").from).toBe(2);
  });

  test("a page counts what each step printed, so a few steps with long outputs still make a page of bounded size", () => {
    const dir = tempDir();
    dirs.push(dir);
    const j = new Journal(dir);
    j.record({ ev: "session", id: "steps" } as never);
    j.record({ ev: "user", qid: "q", text: "go" });
    for (let i = 0; i < 3; i++) {
      j.record({ ev: "tool", id: `t${i}`, name: "Bash", status: "running", input: { command: `step ${i}` } });
      j.record({ ev: "tool", id: `t${i}`, name: "Bash", status: "done", output: "x".repeat(1_500_000), code: 0 });
    }
    j.record({ ev: "done", stop: "end_turn" });
    const page = j.page("steps");
    expect(page.items).toHaveLength(1);
    expect(page.items[0]!.step).toMatchObject({ status: "done", input: { command: "step 2" }, code: 0 });
  });

  test("a compaction is a summary item where it happened, and a conversation the engine reads back keeps everything kept before", () => {
    const dir = tempDir();
    dirs.push(dir);
    const j = new Journal(dir);
    fill(j, 3, 1);
    j.record({ ev: "summarized" });
    j.record({ ev: "user", qid: "after", text: "after" });
    j.record({ ev: "done", stop: "end_turn" });
    j.record({ ev: "loaded", id: "long", items: [{ k: "summary", text: "" }, { k: "user", text: "after" }] });
    expect(j.items("long")!.map((i) => i.k)).toEqual(["user", "user", "user", "summary", "user"]);
    expect(j.page("long").items).toHaveLength(5);
  });
});

describe("ids put on a conversation that came without them", () => {
  test("by order and words: the same words said twice get their own ids, and a message the journal lacks stays as it is", () => {
    const kept = [{ k: "user" as const, text: "same", qid: "a" }, { k: "assistant" as const, text: "ok" }, { k: "user" as const, text: "same", qid: "b" }];
    const came = [{ k: "user" as const, text: "same" }, { k: "assistant" as const, text: "ok" }, { k: "user" as const, text: "same" }, { k: "user" as const, text: "new" }];
    expect(withQids(came, kept).map((i) => i.qid)).toEqual(["a", undefined, "b", undefined]);
    expect(withQids(came, undefined)).toEqual(came);
  });
});

describe("a conversation opened again", () => {
  test("says which message is which, so a window that already has one does not add it twice", async () => {
    const state = tempDir(), work = tempDir();
    dirs.push(state, work);
    const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" };
    const hub = createHub({ json: false, yes: false, thinking: false, cwd: work } as never, fakeIO({ env }).io, { watch: false });
    const got: { ev: string; id?: string; items?: { k: string; text: string; qid?: string }[] }[] = [];
    hub.attach({ send: (line) => { got.push(JSON.parse(String(line))); } }, 0);
    hub.command(JSON.stringify({ cmd: "prompt", text: "hello there", qid: "q7" }), () => undefined);
    await until(() => got.some((e) => e.ev === "done"));
    const id = got.find((e) => e.ev === "session")!.id!;
    hub.command(JSON.stringify({ cmd: "load", id }), () => undefined);
    await until(() => got.some((e) => e.ev === "loaded"));
    expect(got.find((e) => e.ev === "loaded")!.items![0]).toEqual({ k: "user", text: "hello there", qid: "q7" });
    await hub.stop();
  });
});

describe("a step seen by a window that was not there when it ran", () => {
  test("a window that opens the conversation later is given each step's command, output and exit code, not only its name", async () => {
    const state = tempDir(), work = tempDir();
    dirs.push(state, work);
    const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" };
    const hub = createHub({ json: false, yes: true, thinking: false, cwd: work } as never, fakeIO({ env }).io, { watch: false });
    const first: { ev: string }[] = [];
    hub.attach({ send: (line) => { first.push(JSON.parse(String(line))); } }, 0);
    hub.command(JSON.stringify({ cmd: "prompt", text: "run bash please", qid: "q1" }), () => undefined);
    await until(() => first.some((e) => e.ev === "done"));
    const later: { ev: string; items?: { k: string; text: string; step?: { input?: unknown; output?: string; code?: number | null } }[] }[] = [];
    hub.attach({ send: (line) => { later.push(JSON.parse(String(line))); } }, 0);
    await until(() => later.some((e) => e.ev === "synced"));
    const step = later.find((e) => e.ev === "loaded")!.items!.find((i) => i.k === "tool")!;
    expect(step.text).toBe("Bash");
    expect(step.step?.input).toMatchObject({ command: "echo from-shell" });
    expect(step.step?.output).toContain("from-shell");
    expect(step.step?.code).toBe(0);
    await hub.stop();
  });
});

describe("a helper's steps, kept", () => {
  const helperTurn = (j: Journal, id: string, filler = 0): void => {
    j.record({ ev: "session", id } as never);
    j.record({ ev: "user", qid: "q", text: "look around" });
    j.record({ ev: "tool", id: "h", name: "Agent", status: "running", input: { description: "Look around" } });
    for (let i = 0; i < filler; i++) j.record({ ev: "tool", id: `o${i}`, name: "Read", status: "done", output: "o" });
    j.record({ ev: "tool", id: "h.1", name: "Read", status: "running", input: { file_path: "a.txt" }, parent: "h" });
    j.record({ ev: "tool", id: "h.1", name: "Read", status: "done", output: "alpha", parent: "h" });
    j.record({ ev: "tool", id: "h", name: "Agent", status: "done", output: "found it" });
    j.record({ ev: "done", stop: "end_turn" });
  };

  test("a helper's step says how many items back its helper is", () => {
    const dir = tempDir();
    dirs.push(dir);
    const j = new Journal(dir);
    helperTurn(j, "helped", 2);
    const items = j.items("helped")!;
    expect(items.map((i) => i.text)).toEqual(["look around", "Agent", "Read", "Read", "Read"]);
    expect(items[4]!.step).toMatchObject({ parent: 3, input: { file_path: "a.txt" }, output: "alpha" });
    expect(items[1]!.step?.parent).toBeUndefined();
  });

  test("a page never starts between a helper and its steps", () => {
    const dir = tempDir();
    dirs.push(dir);
    const j = new Journal(dir);
    helperTurn(j, "helped", 3);
    const page = j.page("helped", undefined, 2);
    expect(page.from).toBe(1);
    expect(page.items[0]!.text).toBe("Agent");
  });
});

describe("a conversation sent to another computer", () => {
  test("keeps each step, cut to what a part carries, and a helper's steps still point at the helper", () => {
    const items = [
      { k: "user" as const, text: "go" }, { k: "summary" as const, text: "" }, { k: "tool" as const, text: "Agent", step: { input: { description: "d" } } },
      { k: "tool" as const, text: "Bash", step: { parent: 1, input: { command: "ls -la" }, output: "z".repeat(40_000), code: 0 } },
    ];
    const parts = partsToSend(items);
    const sent = parts.flat();
    expect(sent.map((i) => i.k)).toEqual(["user", "tool", "tool"]);
    expect(sent[2]!.step).toMatchObject({ parent: 1, input: { command: "ls -la" }, code: 0, truncated: true });
    expect(sent[2]!.step!.output!.length).toBe(30_000);
  });

  test("starts a new part before one grows past what a part may carry", () => {
    const items = Array.from({ length: 30 }, (_, n) => ({ k: "tool" as const, text: "Bash", step: { input: { command: `c${n}` }, output: "w".repeat(20_000) } }));
    const parts = partsToSend(items);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => JSON.stringify(p).length <= 400_000)).toBe(true);
    expect(parts.flat()).toHaveLength(30);
  });
});

test("a conversation rebuilt from its history keeps which messages came from another agent", () => {
  expect(messagesOf([{ k: "user", text: "the team agreed", from: { agent: "a-1", name: "Helper" } }, { k: "user", text: "ok" }, { k: "assistant", text: "fine" }])).toEqual([{ role: "user", content: "the team agreed", outside: true }, { role: "user", content: "ok" }, { role: "assistant", content: "fine" }]);
});
