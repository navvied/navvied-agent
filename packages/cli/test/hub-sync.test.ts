import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { FileSessionStore, type Message } from "@navvied/engine";
import { createHub, type Attached } from "../src/commands/hub.ts";
import { configPath, journalDir, sessionsDir } from "../src/config.ts";
import { Journal } from "../src/journal.ts";
import { endHub, fakeIO, remove, startMockModel, tempDir, until } from "./helpers.ts";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(() => { mock.stop(); dirs.forEach(remove); });

type Item = { k: string; text: string; qid?: string };
type Ev = { ev: string; id?: string; seq?: number; eid?: string; bg?: string; text?: string; qid?: string; from?: number; items?: Item[]; models?: { id: string; current?: boolean }[]; [k: string]: unknown };

function openHub(hubExtra: Record<string, unknown> = {}) {
  const state = tempDir(), work = tempDir();
  dirs.push(state, work);
  const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_GUEST_MODELS: "0" };
  const file = configPath(env);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ default: "own", models: { own: { baseUrl: mock.url, model: "mock-model", window: 100000, apiKey: "k" }, other: { baseUrl: mock.url, model: "mock-other", window: 100000, apiKey: "k" } } }));
  const hub = createHub({ json: false, yes: false, thinking: false, cwd: work } as never, fakeIO({ env }).io, { watch: false, import: false, ...hubExtra });
  const look = (since = 0, open?: string) => {
    const got: Ev[] = [];
    const attached: Attached = hub.attach({ send: (line) => { got.push(JSON.parse(String(line))); } }, since, undefined, open);
    const front = (ev: string): Ev[] => got.filter((e) => e.ev === ev && e.bg === undefined);
    const turn = async (text: string, qid: string): Promise<void> => {
      attached.command(JSON.stringify({ cmd: "prompt", text, qid, mode: "auto" }));
      await until(() => { const taken = got.findIndex((e) => e.ev === "taken" && e.qid === qid); return taken >= 0 && got.slice(taken).some((e) => e.ev === "done" && e.bg === undefined); });
    };
    return { got, front, turn, send: (cmd: object): void => attached.command(JSON.stringify(cmd)), leave: (): void => attached.detach(), synced: (): boolean => got.some((e) => e.ev === "synced"), last: (): number => Math.max(0, ...got.map((e) => Number(e.seq ?? 0))) };
  };
  return { hub, env, look, end: () => endHub(hub) };
}

const beforeSynced = (got: Ev[]): Ev[] => got.slice(0, got.findIndex((e) => e.ev === "synced"));

describe("a window that arrives is shown a snapshot, then only what is still going on", () => {
  test("finished turns come as one loaded snapshot, never event by event, and then synced", async () => {
    const h = openHub();
    const laptop = h.look();
    await laptop.turn("first question", "q1");
    await laptop.turn("second question", "q2");
    await laptop.turn("third question", "q3");
    const phone = h.look();
    const seen = beforeSynced(phone.got);
    expect(seen.filter((e) => e.ev === "loaded")).toHaveLength(1);
    expect(seen.find((e) => e.ev === "loaded")!.items!.filter((i) => i.k === "user").map((i) => i.text)).toEqual(["first question", "second question", "third question"]);
    expect(seen.find((e) => e.ev === "loaded")!.from).toBe(0);
    expect(seen.filter((e) => ["user", "text", "taken", "done", "session"].includes(e.ev))).toEqual([]);
    expect(seen.some((e) => e.ev === "caps")).toBe(true);
    expect(phone.got.at(-1)!.ev).toBe("synced");
    await h.end();
  });

  test("a turn still running comes after the snapshot, event by event", async () => {
    const h = openHub();
    const laptop = h.look();
    await laptop.turn("first question", "q1");
    const before = laptop.front("text").length;
    laptop.send({ cmd: "prompt", text: "held one", qid: "q2", mode: "auto" });
    await until(() => laptop.front("taken").some((e) => e.qid === "q2") && laptop.front("text").length > before);
    const phone = h.look();
    const seen = beforeSynced(phone.got);
    const loaded = seen.findIndex((e) => e.ev === "loaded");
    expect(seen[loaded]!.items!.filter((i) => i.k === "user").map((i) => i.text)).toEqual(["first question", "held one"]);
    expect(seen.slice(loaded + 1).filter((e) => e.ev === "taken").map((e) => e.qid)).toEqual(["q2"]);
    expect(seen.slice(loaded + 1).some((e) => e.ev === "text")).toBe(true);
    expect(seen.filter((e) => e.ev === "done")).toEqual([]);
    expect(phone.got.find((e) => e.ev === "synced")!.running).toEqual(["agent"]);
    mock.release();
    await until(() => phone.front("done").length === 1);
    await h.end();
  });
});

describe("the window names its conversation", () => {
  test("a refresh with the address of an earlier conversation is shown that one, never the one used last", async () => {
    const h = openHub();
    const laptop = h.look();
    await laptop.turn("the first conversation", "q1");
    const first = laptop.front("session").at(-1)!.id!;
    laptop.send({ cmd: "new" });
    await until(() => laptop.front("session").at(-1)!.id !== first);
    await laptop.turn("the second conversation", "q2");
    const second = laptop.front("session").at(-1)!.id!;
    laptop.leave();
    const again = h.look(0, first);
    await until(again.synced);
    const seen = beforeSynced(again.got);
    expect(seen.filter((e) => e.ev === "loaded").map((e) => e.id)).toEqual([first]);
    expect(again.got.some((e) => (e.ev === "loaded" || e.ev === "session") && e.id === second)).toBe(false);
    await h.end();
  });
});

describe("catching up after a cut link", () => {
  test("cut mid-turn and joined again from the last event it drew, every event comes once, in order", async () => {
    const h = openHub();
    const phone = h.look();
    phone.send({ cmd: "prompt", text: "held one", qid: "q1", mode: "auto" });
    await until(() => phone.front("text").length > 0);
    const drawn = [...phone.got];
    phone.leave();
    mock.release();
    const laptop = h.look();
    await until(() => laptop.front("done").length === 1);
    const back = h.look(Math.max(...drawn.map((e) => Number(e.seq ?? 0))));
    await until(back.synced);
    const all = [...drawn, ...back.got].filter((e) => e.eid !== undefined);
    expect(new Set(all.map((e) => e.eid)).size).toBe(all.length);
    const seqs = back.got.filter((e) => e.seq !== undefined).map((e) => e.seq!);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(back.got.filter((e) => e.ev === "done")).toHaveLength(1);
    expect(back.got.some((e) => e.ev === "loaded")).toBe(false);
    expect([...drawn, ...back.got].filter((e) => e.ev === "text").map((e) => e.text).join("")).toBe("answer that waits to be let go");
    await h.end();
  });

  test("a gap older than what the hub keeps is answered with a fresh snapshot, never a partial replay", async () => {
    const h = openHub({ kept: 20 });
    const laptop = h.look();
    await laptop.turn("first question", "q1");
    const at = laptop.last();
    for (let i = 0; i < 4; i++) await laptop.turn(`more ${i}`, `m${i}`);
    const back = h.look(at);
    await until(back.synced);
    const seen = beforeSynced(back.got);
    expect(seen.filter((e) => e.ev === "loaded")).toHaveLength(1);
    expect(seen.find((e) => e.ev === "loaded")!.items!.filter((i) => i.k === "user")).toHaveLength(5);
    expect(seen.filter((e) => e.ev === "text" || e.ev === "done")).toEqual([]);
    await h.end();
  });

  test("a window that saw more than this hub has said (another run of it) is given a fresh snapshot", async () => {
    const h = openHub();
    const laptop = h.look();
    await laptop.turn("first question", "q1");
    const back = h.look(laptop.last() + 10_000);
    await until(back.synced);
    expect(beforeSynced(back.got).filter((e) => e.ev === "loaded")).toHaveLength(1);
    await h.end();
  });
});

describe("history pages back to the first message", () => {
  test("a conversation of 500 items opens on its newest, and paging back reaches the first, every text whole", async () => {
    const h = openHub();
    const long = "y".repeat(6000);
    const messages: Message[] = Array.from({ length: 500 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `${i} ${long}` }) as Message);
    new FileSessionStore(sessionsDir(h.env)).save("long-one", messages);
    new Journal(journalDir(h.env)).write("long-one", messages.map((m, i) => ({ k: i % 2 ? "assistant" : "user", text: String(m.content) })));
    const w = h.look();
    await until(w.synced);
    w.send({ cmd: "load", id: "long-one" });
    await until(() => w.front("loaded").some((e) => e.id === "long-one"));
    const loaded = w.front("loaded").find((e) => e.id === "long-one")!;
    expect(loaded.items).toHaveLength(200);
    expect(loaded.from).toBe(300);
    const items = [...loaded.items!];
    let before = loaded.from!;
    while (before > 0) {
      const n = w.got.filter((e) => e.ev === "history").length;
      w.send({ cmd: "history", id: "long-one", before, limit: 150 });
      await until(() => w.got.filter((e) => e.ev === "history").length > n);
      const page = w.got.filter((e) => e.ev === "history").at(-1)!;
      expect(page.id).toBe("long-one");
      items.unshift(...page.items!);
      before = page.from!;
    }
    expect(items).toHaveLength(500);
    expect(items.map((i) => Number(i.text.split(" ")[0]))).toEqual(Array.from({ length: 500 }, (_, i) => i));
    expect(items.every((i) => i.text.length === `${i.text.split(" ")[0]} ${long}`.length)).toBe(true);
    await h.end();
  });

  test("history is answered only to the window that asked", async () => {
    const h = openHub();
    const laptop = h.look(), phone = h.look();
    await laptop.turn("first question", "q1");
    const id = laptop.front("session").at(-1)!.id!;
    laptop.send({ cmd: "history", id, before: 2 });
    await until(() => laptop.got.some((e) => e.ev === "history"));
    expect(laptop.got.find((e) => e.ev === "history")!.items!.map((i) => i.text)).toEqual(["first question", "all done here"]);
    expect(phone.got.some((e) => e.ev === "history")).toBe(false);
    await h.end();
  });
});

describe("the summary of a compaction is not a message", () => {
  test("a compacted conversation is read back with a summary item where it was compacted, and no user item holds the summary", async () => {
    const h = openHub();
    const laptop = h.look();
    for (let i = 0; i < 4; i++) await laptop.turn(`question ${i}`, `q${i}`);
    laptop.send({ cmd: "compact" });
    await until(() => laptop.front("done").length === 5);
    expect(laptop.front("summarized")).toHaveLength(1);
    const id = laptop.front("session").at(-1)!.id!;
    const phone = h.look();
    const loaded = beforeSynced(phone.got).find((e) => e.ev === "loaded")!;
    expect(loaded.items!.map((i) => i.k)).toEqual(["user", "assistant", "user", "assistant", "user", "assistant", "user", "assistant", "summary"]);
    laptop.send({ cmd: "load", id });
    await until(() => laptop.front("loaded").length === 1);
    const again = laptop.front("loaded")[0]!.items!;
    expect(again.some((i) => i.k === "user" && /Summary of the earlier/.test(i.text))).toBe(false);
    expect(again.filter((i) => i.k === "summary")).toHaveLength(1);
    await h.end();
  });
});

describe("a message goes to the conversation the window shows", () => {
  test("a message that names its conversation lands there, even after the window was moved to another", async () => {
    const h = openHub();
    const w = h.look();
    await w.turn("first question", "q1");
    const first = w.front("session").at(-1)?.id ?? w.front("loaded").at(-1)?.id;
    expect(first).toBeDefined();
    const n = w.got.length;
    w.send({ cmd: "new" });
    await until(() => w.got.slice(n).some((e) => e.ev === "session" && e.bg === undefined && e.id !== first));
    w.send({ cmd: "prompt", text: "for the first one", qid: "q2", mode: "auto", conversation: first });
    await until(() => w.got.some((e) => e.ev === "taken" && e.qid === "q2"));
    const opened = w.got.filter((e) => (e.ev === "loaded" || e.ev === "session") && e.bg === undefined).at(-1);
    expect(opened?.id).toBe(first);
    await h.end();
  });
});

describe("the engine owns the model", () => {
  test("a model chosen in one window is the current one in every window, and the next message from any of them goes to it", async () => {
    const h = openHub();
    const laptop = h.look(), phone = h.look();
    await laptop.turn("first question", "q1");
    laptop.send({ cmd: "model", id: "other" });
    const current = (w: ReturnType<typeof h.look>): string | undefined => w.front("caps").at(-1)?.models?.find((m) => m.current)?.id;
    await until(() => current(laptop) === "other" && current(phone) === "other");
    const asked = mock.requests.length;
    await phone.turn("second question", "q2");
    expect(mock.requests.slice(asked).map((r) => r.body.model)).toContain("mock-other");
    expect(mock.requests.slice(asked).map((r) => r.body.model)).not.toContain("mock-model");
    await h.end();
  });

  test("a permission mode chosen in one window is the mode of every window, at once and without a message", async () => {
    const h = openHub();
    const laptop = h.look(), phone = h.look();
    await laptop.turn("first question", "q1");
    laptop.send({ cmd: "mode", mode: "plan" });
    const mode = (w: ReturnType<typeof h.look>): unknown => w.front("caps").at(-1)?.mode;
    await until(() => mode(laptop) === "plan" && mode(phone) === "plan");
    phone.send({ cmd: "mode", mode: "bypass" });
    await until(() => mode(laptop) === "bypass" && mode(phone) === "bypass");
    await h.end();
  });
});

describe("a message says where it goes", () => {
  test("a message that starts a new conversation never lands in the one the window shows", async () => {
    const h = openHub();
    const laptop = h.look();
    await laptop.turn("the conversation already open", "q1");
    const open = laptop.front("session").at(-1)!.id!;
    const phone = h.look(0);
    await until(phone.synced);
    phone.send({ cmd: "prompt", text: "a new one", qid: "q2", fresh: true, mode: "auto" });
    await until(() => phone.got.some((e) => e.ev === "done" && e.bg === undefined && phone.got.some((s) => s.ev === "session" && s.id !== open)));
    const started = phone.front("session").at(-1)!.id!;
    expect(started).not.toBe(open);
    const users = phone.got.filter((e) => e.ev === "user").map((e) => e.text);
    expect(users).toEqual(["a new one"]);
    await h.end();
  });

  const newChatReaches = async (send: (phone: ReturnType<ReturnType<typeof openHub>["look"]>) => void): Promise<{ old: string; started: string; context: string[] }> => {
    const h = openHub();
    const laptop = h.look();
    await laptop.turn("the old conversation about a phone module", "q1");
    const old = laptop.front("session").at(-1)!.id!;
    laptop.send({ cmd: "prompt", text: "held work of the old conversation", qid: "q2", mode: "auto" });
    await until(() => laptop.front("taken").some((e) => e.qid === "q2"));
    const phone = h.look(0);
    await until(phone.synced);
    const asked = mock.requests.length;
    send(phone);
    await until(() => phone.got.some((e) => e.ev === "taken" && e.qid === "q3") && phone.got.some((e) => e.ev === "done" && e.bg === undefined));
    const request = mock.requests.slice(asked).find((r) => JSON.stringify(r.body.messages).includes("halo dari mac"));
    const context = (request?.body.messages ?? []).filter((m: { role: string }) => m.role === "user").map((m: { content: unknown }) => JSON.stringify(m.content));
    const started = phone.front("session").at(-1)!.id!;
    expect(laptop.front("done").filter((e) => e.qid === "q2")).toEqual([]);
    mock.release();
    await h.end();
    return { old, started, context };
  };

  test("a new chat whose window also asked for a new conversation starts one while another window's is busy", async () => {
    const seen = await newChatReaches((phone) => { phone.send({ cmd: "new" }); phone.send({ cmd: "prompt", text: "halo dari mac", qid: "q3", fresh: true, mode: "auto" }); });
    expect(seen.started).not.toBe(seen.old);
    expect(seen.context.some((c) => c.includes("phone module") || c.includes("held work"))).toBe(false);
    expect(seen.context.some((c) => c.includes("halo dari mac"))).toBe(true);
  });

  test("a new chat sent on a connection that was already open starts a new conversation while another window's is busy", async () => {
    const seen = await newChatReaches((phone) => { phone.send({ cmd: "prompt", text: "halo dari mac", qid: "q3", fresh: true, mode: "auto" }); });
    expect(seen.started).not.toBe(seen.old);
    expect(seen.context.some((c) => c.includes("phone module") || c.includes("held work"))).toBe(false);
    expect(seen.context.some((c) => c.includes("halo dari mac"))).toBe(true);
  });
});
