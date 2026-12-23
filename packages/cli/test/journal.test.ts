import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Journal, withQids } from "../src/journal.ts";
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
