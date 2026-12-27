import { describe, expect, test } from "bun:test";
import { memoryCounts, memoryDelta, memoryPageOf, type EngineEvent, type MemoryListAsk, type MemoryNote, type PluginInfo } from "@navvied/protocol";
import { agentsScreen } from "../src/agents-screen.ts";
import { RememberedLines, memoryHubRows, undoRemembered } from "../src/memory-screen.ts";
import { pluginsScreen, trustProjectFirst } from "../src/plugins-screen.ts";
import { Presenter } from "../src/presenter.ts";
import { Renderer } from "../src/render.ts";
import { browserLine, hookLine } from "../src/step-events.ts";
import { fakeIO } from "./helpers.ts";
import { FakeLink, scripted } from "./providers-helpers.ts";

const NO_SKILL_CHANGES = { ev: "skill.review", items: [], history: [] } as EngineEvent;

class Hub extends FakeLink {
  constructor(private script: Record<string, EngineEvent[] | ((c: Record<string, unknown>) => EngineEvent | string)>, private flow: Record<string, EngineEvent[]> = {}) { super((c) => { const s = script[c.cmd as string] ?? (c.cmd === "skill.review" ? [NO_SKILL_CHANGES] : undefined); return typeof s === "function" ? s(c) : s?.[0]; }); }
  override send(cmd: object): void {
    super.send(cmd);
    for (const e of this.flow[(cmd as { cmd: string }).cmd] ?? []) queueMicrotask(() => this.emit(e));
  }
}

describe("steps beside a step", () => {
  const hook = (over: object) => ({ ev: "hook", event: "PreToolUse", decision: "allowed", hook: "no force push", tool: "Bash", ...over }) as Extract<EngineEvent, { ev: "hook" }>;
  test("a hook that decided is said in the page's words", () => {
    expect(hookLine(hook({}))).toBeUndefined();
    expect(hookLine(hook({ decision: "blocked", reason: "Pushing with force is not allowed here." }))).toEqual({ mark: "bad", title: "Hook stopped Bash", under: "The hook “no force push” said: Pushing with force is not allowed here." });
    expect(hookLine(hook({ event: "PostToolUse", decision: "changed", tool: "Write", reason: "ran the formatter" }))).toEqual({ mark: "ok", title: "Hook after Write", right: "ran the formatter" });
  });
  test("what the browser saw is said once, in the page's words", () => {
    const b = (e: object) => browserLine({ ev: "browser", ...e } as Extract<EngineEvent, { ev: "browser" }>);
    expect(b({ what: "dialog", state: "answered", type: "confirm", accepted: false })).toEqual({ mark: "ok", title: "Answered a dialog", right: "Cancel" });
    expect(b({ what: "download", state: "done", name: "report.pdf", bytes: 86_016, path: "/w/downloads/report.pdf" })).toEqual({ mark: "ok", title: "Saved a download", right: "report.pdf, 84 KB", under: "/w/downloads/report.pdf" });
    expect(b({ what: "ref", state: "expired", why: "page-changed" })!.under).toBe("The page changed. navvied looks again.");
    expect(b({ what: "ref", state: "expired", why: "unknown" })!.under).toBe("That number is not on this page.");
    expect(b({ what: "upload", state: "asked" })).toBeUndefined();
  });
  test("they reach the screen as lines of their own", () => {
    const f = fakeIO({ color: false, interactive: true });
    const io = { ...f.io, live: () => undefined };
    const p = new Presenter(io, new Renderer(io, { thinking: false }), { cwd: () => "/w", thinking: false, width: () => 70, now: () => 0, every: () => () => undefined });
    p.handle({ ev: "user", qid: "q", text: "x" });
    p.handle(hook({ decision: "blocked", reason: "No." }));
    expect(f.err()).toContain("Hook stopped Bash");
    expect(f.err()).toContain("The hook “no force push” said: No.");
  });
});

describe("/memory", () => {
  const pending = (items: object[]): EngineEvent => ({ ev: "memory.pending", count: items.length, items } as EngineEvent);
  const item = { id: "m1", scope: "project", action: "add", text: "Prefers short answers", origin: "self", source: "message", n: 3, at: 1 };
  test("it says whether it learns, how many wait, and keeps or dismisses one", async () => {
    const l = new Hub({ "memory.extract": [{ ev: "memory.extract", mode: "rules" }], "memory.pending": [pending([item])] });
    const t = scripted([0, "Keep"]);
    const rows = await memoryHubRows(t.kit(l));
    expect(rows.map((r) => r.label)).toEqual(["on   Learn from conversations", "Waiting for your OK  1", "Remembered"]);
    expect(rows[1]!.hint).toBeUndefined();
    await rows[1]!.run();
    expect(l.commands("memory.pending").find((c) => c.action)).toEqual({ cmd: "memory.pending", action: "accept", id: "m1" });
    expect(t.shown[0]!.items[0]).toMatchObject({ label: "Prefers short answers", hint: "From your message 3" });
  });
  test("a waiting change says what accepting it does, in the web's words: Change, Forget, Retire", async () => {
    const items = (["replace", "forget", "retire"] as const).map((action, i) => ({ ...item, id: `m${i}`, action, source: "tool", n: undefined }));
    const l = new Hub({ "memory.extract": [{ ev: "memory.extract", mode: "rules" }], "memory.pending": [pending(items)] });
    const t = scripted([2, undefined, undefined]);
    await (await memoryHubRows(t.kit(l)))[1]!.run();
    expect(t.shown[0]!.items.map((i) => i.hint)).toEqual(["Change. From a tool", "Forget. From a tool", "Retire. From a tool"]);
    expect(t.shown[1]!.frame.body?.join(" ")).toContain("Retire. From a tool");
  });
  test("learning is switched off by a press, and nothing is waiting then", async () => {
    const l = new Hub({ "memory.extract": [{ ev: "memory.extract", mode: "rules" }], "memory.pending": [pending([])] });
    const t = scripted([]);
    const rows = await memoryHubRows(t.kit(l));
    await rows[0]!.run();
    expect(l.commands("memory.extract").at(-1)).toEqual({ cmd: "memory.extract", mode: "off" });
    expect(rows[1]!.hint).toBe("Nothing is waiting.");
  });
  test("a waiting change that can be compared offers Compare on your model, or Keep without comparing", async () => {
    const l = new Hub({ "memory.extract": [{ ev: "memory.extract", mode: "rules" }], "memory.pending": [pending([{ ...item, compare: true }])] });
    const t = scripted([0, "Compare on your model", 0, "Keep without comparing"]);
    await (await memoryHubRows(t.kit(l)))[1]!.run();
    expect(t.shown[1]!.items.map((i) => i.label)).toEqual(["Compare on your model", "Keep without comparing", "Dismiss"]);
    expect(l.commands("memory.pending").filter((c) => c.action)).toEqual([{ cmd: "memory.pending", action: "compare", id: "m1" }, { cmd: "memory.pending", action: "accept", id: "m1" }]);
  });
  test("waiting skill changes are in the same list, counted, with the compare choices when they can be compared", async () => {
    const skills = (items: object[]): EngineEvent => ({ ev: "skill.review", items, history: [] } as EngineEvent);
    const change = { id: "c1", kind: "change", name: "release-notes", summary: "patch release-notes", compare: true };
    const plain = { id: "c2", kind: "change", name: "deploy", summary: "create deploy" };
    const trust = { id: "trust:x", kind: "trust", name: "x", summary: "x" };
    const l = new Hub({ "memory.extract": [{ ev: "memory.extract", mode: "rules" }], "memory.pending": [pending([item])], "skill.review": (c) => skills(c.id === "c1" ? [plain, trust] : c.id === "c2" ? [trust] : [change, plain, trust]) });
    const t = scripted(["release-notes", "Compare on your model", "deploy", "Dismiss", undefined]);
    const rows = await memoryHubRows(t.kit(l));
    expect(rows[1]!.label).toBe("Waiting for your OK  3");
    await rows[1]!.run();
    expect(t.shown[0]!.items).toEqual([{ label: "Prefers short answers", hint: "From your message 3" }, { label: "release-notes", hint: "Skill" }, { label: "deploy", hint: "Skill" }]);
    expect(t.shown[1]!.items.map((i) => i.label)).toEqual(["Compare on your model", "Keep without comparing", "Dismiss"]);
    expect(t.shown[3]!.items.map((i) => i.label)).toEqual(["Keep", "Dismiss"]);
    expect(l.commands("skill.review").filter((c) => c.id)).toEqual([{ cmd: "skill.review", id: "c1", compare: true }, { cmd: "skill.review", id: "c2", accept: false }]);
  });
  test("with learning off, what already waits can still be opened and kept", async () => {
    const l = new Hub({ "memory.extract": [{ ev: "memory.extract", mode: "off" }], "memory.pending": [pending([item])] });
    const t = scripted([0, "Keep"]);
    const rows = await memoryHubRows(t.kit(l));
    expect(rows[1]!.label).toBe("Waiting for your OK  1");
    await rows[1]!.run();
    expect(l.commands("memory.pending").find((c) => c.action)).toEqual({ cmd: "memory.pending", action: "accept", id: "m1" });
  });
  const note = (id: string, scope: string, title: string, more: object = {}) => ({ id, scope, date: "2026-12-24", text: title, origin: "user", title, body: title, kind: "note", tags: [], status: "active", uses: 0, author: "the person, 2026-12-24", ...more });
  type Next = object[] | { items: object[]; head: object } | ((c: Record<string, unknown>) => EngineEvent | string);
  const PLACE = "all-notes";
  const served = (start: object[], head: object, more: Record<string, Next> = {}) => {
    let all = start as MemoryNote[], now = head, version = 1, link: FakeLink | undefined;
    const headOf = () => ({ counts: memoryCounts(all), exportable: all.length > 0, ...now });
    const advance = (items: MemoryNote[]): EngineEvent | undefined => {
      const d = memoryDelta(all, items);
      all = items;
      if (d !== "reset" && !d.put.length && !d.gone.length) return undefined;
      const from = version++;
      return { ev: "memory.changed", place: PLACE, from: String(from), to: String(version), ...(d === "reset" ? { put: [], gone: [], reset: true } : d), ...headOf() } as EngineEvent;
    };
    const page = (c: Record<string, unknown>): EngineEvent => {
      const ask = c as MemoryListAsk;
      return { ev: "memory.notes", ...memoryPageOf(all, ask), ...(ask.scope ? { scope: ask.scope } : {}), ...(ask.find ? { find: ask.find } : {}), ...(ask.after ? { after: ask.after } : {}), versions: { [PLACE]: String(version) }, ...headOf() } as EngineEvent;
    };
    const change = (next: Exclude<Next, (c: Record<string, unknown>) => unknown>) => (): EngineEvent => {
      if (!Array.isArray(next)) now = next.head;
      const e = advance((Array.isArray(next) ? next : next.items) as MemoryNote[]);
      if (e) link?.emit(e);
      return { ev: "memory.done" } as EngineEvent;
    };
    const script = { "memory.list": page, ...Object.fromEntries(Object.entries(more).map(([cmd, next]) => [cmd, typeof next === "function" ? next : change(next)])) };
    const push = (items: object[]): void => { const e = advance(items as MemoryNote[]); if (e) link?.emit(e); };
    return { script, push, wire: (l: FakeLink): FakeLink => { link = l; return l; } };
  };
  const PLACES = { places: ["conversation", "project", "user"] };
  const joko = note("n1", "conversation", "My name here is JOKO");
  const tests = note("n2", "project", "Tests run with bun", { body: "Run the whole suite with bun test.", kind: "instruction", tags: ["build"], evidence: "package.json:12", uses: 9, undoable: true, history: [{ at: Date.UTC(2026, 11, 23), title: "Tests run with npm", body: "Tests run with npm", tags: ["build"] }] });
  const english = note("n3", "project", "Answers in English");
  const builds = note("n4", "project", "Builds run with make", { tags: ["build"] });
  const base = { "memory.extract": [{ ev: "memory.extract", mode: "rules" }] as EngineEvent[], "memory.pending": [pending([])] };
  const hub = (more: Record<string, Next> = {}, start: object[] = [joko, tests, english, builds]) => { const srv = served(start, { ...PLACES, undo: { id: "n1", title: "My name here is JOKO", at: 5 } }, more); return srv.wire(new Hub({ ...base, ...srv.script })) as Hub; };
  test("what is remembered is under a heading per place, then per tag, as on the web, and the undo row undoes exactly the change it names", async () => {
    const l = hub({ "memory.undo": [tests, english, builds] });
    const t = scripted(["Undo: My name here is JOKO", undefined]);
    await (await memoryHubRows(t.kit(l)))[2]!.run();
    expect(t.shown[0]!.items).toEqual([
      { label: "Where: All" },
      { label: "Search" },
      { label: "Undo: My name here is JOKO", hint: "Last change" },
      { label: "My name here is JOKO", hint: "Note", section: "This conversation" },
      { label: "Answers in English", hint: "Note", section: "This project" },
      { label: "Tests run with bun", hint: "Rule, build", section: "This project", subsection: "build" },
      { label: "Builds run with make", hint: "Note, build", section: "This project", subsection: "build" },
    ]);
    expect(t.shown[0]!.frame.body).toBeUndefined();
    expect(l.commands("memory.undo")).toEqual([{ cmd: "memory.undo", id: "n1", at: 5 }]);
  });
  test("a record whose evidence changed shows the Out of date chip in its row, as on the web", async () => {
    const stale = note("n5", "project", "Server port", { body: "The server listens on port 8080.", status: "stale", evidence: "config.ts:12" });
    const l = hub({}, [stale]);
    const t = scripted([undefined]);
    await (await memoryHubRows(t.kit(l)))[2]!.run();
    expect(t.shown[0]!.items.find((i) => i.label === "Server port")).toEqual({ label: "Server port", hint: "Note, Out of date", section: "This project" });
  });
  test("Where narrows the list to one place, offering only the places this conversation has, and All shows every place again", async () => {
    const l = hub();
    const t = scripted(["Where: All", "This project", "Where: This project", "You", "Where: You", "All", undefined]);
    await (await memoryHubRows(t.kit(l)))[2]!.run();
    expect(t.shown[1]!.title).toBe("Where");
    expect(t.shown[1]!.items.map((i) => i.label)).toEqual(["All", "This conversation", "You", "This project"]);
    expect(t.shown[2]!.items.map((i) => i.label)).toEqual(["Where: This project", "Search", "Undo: My name here is JOKO", "Answers in English", "Tests run with bun", "Builds run with make"]);
    expect(t.shown[4]!.items.map((i) => i.label)).toEqual(["Where: You", "Search", "Undo: My name here is JOKO"]);
    expect(t.shown[4]!.frame.body).toEqual(["Nothing is remembered here yet."]);
    expect(t.shown[6]!.items).toHaveLength(7);
    expect(l.commands("memory.list")).toEqual([{ cmd: "memory.list" }, { cmd: "memory.list", scope: "project" }, { cmd: "memory.list", scope: "user" }, { cmd: "memory.list" }]);
  });
  test("a place the list no longer has falls back to All", async () => {
    const l = hub({ "memory.forget": { items: [english], head: { places: ["project", "user"] } } }, [joko, english]);
    const t = scripted(["Where: All", "This conversation", "My name here is JOKO", "Forget", undefined]);
    await (await memoryHubRows(t.kit(l)))[2]!.run();
    expect(t.shown[2]!.items.map((i) => i.label)).toEqual(["Where: This conversation", "Search", "Undo: My name here is JOKO", "My name here is JOKO"]);
    expect(t.shown[4]!.items.map((i) => i.label)).toEqual(["Where: All", "Search", "Answers in English"]);
  });
  test("a long list shows one page with Show more at its end, and Search asks the engine for the notes that match", async () => {
    const many = Array.from({ length: 60 }, (_, i) => note(`m${i}`, "user", `Release note ${i}`));
    const l = hub({}, many);
    const t = scripted(["Show more", "Search", undefined], ["note 51"]);
    await (await memoryHubRows(t.kit(l)))[2]!.run();
    expect(t.shown[0]!.items.filter((i) => i.section === "You")).toHaveLength(50);
    expect(t.shown[0]!.items.at(-1)).toEqual({ label: "Show more" });
    expect(t.shown[1]!.items.filter((i) => i.section === "You")).toHaveLength(60);
    expect(t.shown[1]!.items.some((i) => i.label === "Show more")).toBe(false);
    expect(t.shown[3]!.items.map((i) => i.label)).toEqual(["Where: All", "Search: note 51", "Undo: My name here is JOKO", "Release note 51"]);
    expect(l.commands("memory.list")).toEqual([{ cmd: "memory.list" }, { cmd: "memory.list", after: "user:m49", from: 50 }, { cmd: "memory.list", find: "note 51" }]);
  });
  test("a change told while the list is open, also one this screen did not make, is shown at the next look through the same merge, without asking for the list again", async () => {
    const added = note("n8", "project", "Deploys go out on Fridays");
    const srv = served([joko, english], { ...PLACES, undo: { id: "n1", title: "My name here is JOKO", at: 5 } }, { "memory.undo": () => { srv.push([joko, english, added]); return { ev: "memory.done" } as EngineEvent; } });
    const l = srv.wire(new Hub({ ...base, ...srv.script })) as Hub;
    const t = scripted(["Undo: My name here is JOKO", undefined]);
    await (await memoryHubRows(t.kit(l)))[2]!.run();
    expect(t.shown[1]!.items.map((i) => i.label)).toContain("Deploys go out on Fridays");
    expect(l.commands("memory.list")).toHaveLength(1);
  });
  test("the open list is drawn again the moment a change is pushed, with the change in it, without asking for the list", async () => {
    const added = note("n9", "project", "Releases go out on Tuesdays");
    const srv = served([joko, english], { ...PLACES, undo: { id: "n1", title: "My name here is JOKO", at: 5 } });
    const l = srv.wire(new Hub({ ...base, ...srv.script })) as Hub;
    const t = scripted([{ label: undefined, before: () => srv.push([joko, english, added]) }]);
    await (await memoryHubRows(t.kit(l)))[2]!.run();
    expect(t.shown[0]!.items.map((i) => i.label)).toContain("Releases go out on Tuesdays");
    expect(t.watches[0]).toMatchObject({ pushed: expect.any(Function) });
    expect(t.watches[0]!.everyMs).toBeUndefined();
    expect(l.commands("memory.list")).toHaveLength(1);
  });
  const missed = { ev: "memory.changed", place: PLACE, from: "99", to: "100", put: [], gone: [], counts: {}, exportable: true } as unknown as EngineEvent;
  test("a change the list missed reloads as many notes as were shown, never only the first page", async () => {
    const many = Array.from({ length: 60 }, (_, i) => note(`m${i}`, "user", `Release note ${i}`));
    const l = hub({}, many);
    const t = scripted(["Show more", { label: "Search", before: () => l.emit(missed) }, undefined], [undefined]);
    await (await memoryHubRows(t.kit(l)))[2]!.run();
    expect(l.commands("memory.list").at(-1)).toEqual({ cmd: "memory.list", size: 60 });
    expect(t.shown.at(-1)!.items.filter((i) => i.section === "You")).toHaveLength(60);
  });
  test("a reload that fails says why on the list", async () => {
    const srv = served([joko, english], { ...PLACES, undo: { id: "n1", title: "My name here is JOKO", at: 5 } });
    let lists = 0;
    const l = srv.wire(new Hub({ ...base, ...srv.script, "memory.list": (c) => (++lists === 1 ? srv.script["memory.list"]!(c) : "The notes could not be read.") })) as Hub;
    const t = scripted([{ label: "Search", before: () => l.emit(missed) }, undefined], [undefined]);
    await (await memoryHubRows(t.kit(l)))[2]!.run();
    expect(t.shown.at(-1)!.frame.body).toContain("The notes could not be read.");
  });
  test("a record shows what it says, where it shows, who kept it, how often it was used and its source, with the web's actions", async () => {
    const l = hub();
    const t = scripted(["Tests run with bun", "Back", undefined]);
    await (await memoryHubRows(t.kit(l)))[2]!.run();
    expect(t.shown[1]!.title).toBe("Tests run with bun");
    expect(t.shown[1]!.frame.body).toEqual(["Run the whole suite with bun test.", "For this project, 2026-12-24, By you, used 9 times", "Rule, build", "Source: package.json:12"]);
    expect(t.shown[1]!.items.map((i) => i.label)).toEqual(["Edit", "History", "Undo", "Retire", "Forget", "Back"]);
  });
  test("Edit asks the web's fields in the web's order and changes the record by its id and place, moved where asked", async () => {
    const l = hub({ "memory.edit": [joko, english, builds] });
    const t = scripted(["Tests run with bun", "Edit", "Rule", "You", undefined], ["Testing", "Run bun test before a push.", "build, ci"]);
    await (await memoryHubRows(t.kit(l)))[2]!.run();
    expect(t.shown.slice(1).map((s) => s.title)).toEqual(["Tests run with bun", "Title", "What to remember", "Kind", "Where", "Tags", "Remembered"]);
    expect(t.shown[4]!.items.map((i) => i.label)).toEqual(["Note", "Rule", "About you", "Lesson"]);
    expect(t.shown[5]!.items.map((i) => i.label)).toEqual(["This conversation", "Files", "You", "This project"]);
    expect(l.commands("memory.edit")).toEqual([{ cmd: "memory.edit", id: "n2", scope: "project", text: "Run bun test before a push.", to: "user", record: { title: "Testing", kind: "instruction", tags: ["build", "ci"] } }]);
  });
  test("a record moved to Files asks which files", async () => {
    const l = hub({ "memory.edit": [joko, english, builds] });
    const t = scripted(["Tests run with bun", "Edit", "Rule", "Files", undefined], ["Testing", "Run bun test.", "test/**/*.ts, src/*.test.ts", "build"]);
    await (await memoryHubRows(t.kit(l)))[2]!.run();
    expect(t.shown.map((s) => s.title)).toContain("Files");
    expect(l.commands("memory.edit")).toEqual([{ cmd: "memory.edit", id: "n2", scope: "project", text: "Run bun test.", to: "path", record: { title: "Testing", kind: "instruction", tags: ["build"], paths: ["test/**/*.ts", "src/*.test.ts"] } }]);
  });
  test("Esc in the middle of Edit leaves the record as it was and goes back to it", async () => {
    const l = hub();
    const t = scripted(["Tests run with bun", "Edit", undefined, undefined], ["Testing", undefined]);
    await (await memoryHubRows(t.kit(l)))[2]!.run();
    expect(t.shown.map((s) => s.title)).toEqual(["Remembered", "Tests run with bun", "Title", "What to remember", "Tests run with bun", "Remembered"]);
    expect(l.commands("memory.edit")).toEqual([]);
  });
  test("History lists what the record said before, with the day it changed; Undo, Retire and Forget name the record", async () => {
    const l = hub({ "memory.undo": [joko, english, builds], "memory.retire": [joko, english, tests], "memory.forget": [english] });
    const t = scripted(["Tests run with bun", "History", undefined, "Undo", "Builds run with make", "Retire", "My name here is JOKO", "Forget", undefined]);
    await (await memoryHubRows(t.kit(l)))[2]!.run();
    expect(t.shown[2]!.title).toBe("History");
    expect(t.shown[2]!.items).toEqual([{ label: "Tests run with npm", hint: "2026-12-23" }]);
    expect(l.commands("memory.undo")).toEqual([{ cmd: "memory.undo", id: "n2" }]);
    expect(l.commands("memory.retire")).toEqual([{ cmd: "memory.retire", id: "n4", scope: "project" }]);
    expect(l.commands("memory.forget")).toEqual([{ cmd: "memory.forget", id: "n1", scope: "conversation" }]);
  });
  test("an action the engine refuses is said at the top of the list, which stays as it was", async () => {
    const l = hub({ "memory.undo": () => "Changed again since. Edit it in Memory." });
    const t = scripted(["Tests run with bun", "Undo", undefined]);
    await (await memoryHubRows(t.kit(l)))[2]!.run();
    expect(t.shown[2]!.frame.notice).toEqual(["Changed again since. Edit it in Memory."]);
    expect(l.commands("memory.list")).toHaveLength(1);
    expect(t.shown[2]!.items).toEqual(t.shown[0]!.items);
  });
  test("a version lost in a conflict is in its record's History, a record forgotten elsewhere is under the list's History heading, and a version comes back by its id and time", async () => {
    const at = Date.UTC(2026, 11, 24, 9);
    const lostJoko = note("n1", "conversation", "My name here is JOKO", { history: [{ at, title: "My name here is BUDI", body: "My name here is BUDI", tags: [], lost: "changed" }] });
    const gone = { id: "n9", at: at + 1, title: "Works at night", body: "Works at night", tags: [], lost: "forgotten" };
    const head = { places: ["conversation", "user"], lost: [gone] };
    const srv = served([lostJoko], head, { "memory.restore": [joko] }), l = srv.wire(new Hub({ ...base, ...srv.script })) as Hub;
    const t = scripted(["My name here is JOKO", "History", "My name here is BUDI", "Bring back", "Works at night", "Back", undefined]);
    await (await memoryHubRows(t.kit(l)))[2]!.run();
    expect(t.shown[0]!.items).toEqual([{ label: "Where: All" }, { label: "Search" }, { label: "My name here is JOKO", hint: "Note", section: "This conversation" }, { label: "Works at night", hint: "Forgotten elsewhere, 2026-12-24", section: "History" }]);
    expect(t.shown[1]!.items.map((i) => i.label)).toEqual(["Edit", "History", "Retire", "Forget", "Back"]);
    expect(t.shown[2]!.items).toEqual([{ label: "My name here is BUDI", hint: "Replaced elsewhere, 2026-12-24" }]);
    expect(t.shown[3]!.items.map((i) => i.label)).toEqual(["Bring back", "Back"]);
    expect(l.commands("memory.restore")).toEqual([{ cmd: "memory.restore", id: "n1", at }]);
    expect(t.shown[5]!.items.map((i) => i.label)).toEqual(["Bring back", "Back"]);
    expect(l.commands("memory.restore")).toHaveLength(1);
  });
  test("a retired record is under History, and comes back by its id and place with the web's word", async () => {
    const retired = { id: "n7", scope: "project", file: "/w/.navvied/memory.md", title: "Use tabs", body: "Indent with tabs, never spaces." };
    const srv = served([english], { places: ["project", "user"], retired: [retired] }, { "memory.unretire": { items: [english, note("n7", "project", "Use tabs")], head: { places: ["project", "user"] } } }), l = srv.wire(new Hub({ ...base, ...srv.script })) as Hub;
    const t = scripted(["Use tabs", "Back", "Use tabs", "Bring back", undefined]);
    await (await memoryHubRows(t.kit(l)))[2]!.run();
    expect(t.shown[0]!.items.at(-1)).toEqual({ label: "Use tabs", hint: "Retired, for this project", section: "History" });
    expect(t.shown[1]!.title).toBe("Use tabs");
    expect(t.shown[1]!.frame.body).toEqual(["Indent with tabs, never spaces.", "Retired, for this project"]);
    expect(t.shown[1]!.items.map((i) => i.label)).toEqual(["Bring back", "Back"]);
    expect(l.commands("memory.unretire")).toEqual([{ cmd: "memory.unretire", id: "n7", scope: "project", file: "/w/.navvied/memory.md" }]);
    expect(t.shown[4]!.items.map((i) => [i.label, i.section])).toEqual([["Where: All", undefined], ["Search", undefined], ["Answers in English", "This project"], ["Use tabs", "This project"]]);
  });
  test("a suggestion with words the person never wrote shows those words", async () => {
    const l = new Hub({ "memory.extract": [{ ev: "memory.extract", mode: "rules" }], "memory.pending": [pending([{ ...item, n: undefined, unsupported: ["BlueStacks"] }])] });
    const t = scripted([0, undefined]);
    const rows = await memoryHubRows(t.kit(l));
    await rows[1]!.run();
    expect(t.shown[0]!.items[0]).toMatchObject({ label: "Prefers short answers", hint: "From your messages. Not in your messages: BlueStacks" });
  });
  const presenter = () => {
    const f = fakeIO({ color: false, interactive: true });
    const io = { ...f.io, live: () => undefined };
    const p = new Presenter(io, new Renderer(io, { thinking: false }), { cwd: () => "/w", thinking: false, width: () => 70, now: () => 0, every: () => () => undefined });
    p.handle({ ev: "user", qid: "q", text: "x" });
    return { f, p, lines: () => f.err().split("\n").filter((l) => l.includes("Remembered")) };
  };
  test("what a turn remembered is one quiet line in the conversation that names the command undoing it", () => {
    const { p, lines } = presenter();
    p.handle({ ev: "memory.remembered", id: "n1", scope: "user", title: "Uses a Mac and an Android phone", at: 1 });
    p.handle({ ev: "memory.remembered", id: "n2", scope: "project", title: "Deploys on Fridays" });
    expect(lines()).toEqual(["  Remembered: Uses a Mac and an Android phone   Undo: /memory undo", "  Remembered: Deploys on Fridays"]);
  });
  test("a line is marked Undone only when the engine confirms the undo of that very change, once", () => {
    const { f, p, lines } = presenter();
    p.handle({ ev: "memory.remembered", id: "n1", scope: "user", title: "Uses a Mac and an Android phone", at: 1 });
    p.handle({ ev: "memory.remembered", id: "n2", scope: "project", title: "Deploys on Fridays", at: 2 });
    p.handle({ ev: "memory.undone", id: "n2", at: 9, title: "Deploys on Fridays" });
    p.handle({ ev: "memory.undone", id: "n3", at: 2, title: "Merged into a note" });
    expect(lines()).toHaveLength(2);
    p.handle({ ev: "memory.undone", id: "n2", at: 2, title: "Deploys on Fridays" });
    expect(lines()).toEqual(["  Remembered: Uses a Mac and an Android phone   Undo: /memory undo", "  Remembered: Deploys on Fridays   Undo: /memory undo", "  Remembered: Deploys on Fridays   Undone"]);
    expect(f.err().split("Undone").length - 1).toBe(3);
  });
  test("an undo of a change no line of this conversation names is said once, as a notice", () => {
    const { f, p } = presenter();
    p.handle({ ev: "memory.undone", id: "n9", at: 4, title: "Works at night" });
    expect(f.err()).toContain("! Undone: Works at night");
    const g = fakeIO({ color: false });
    new Renderer(g.io, { thinking: false }).handle({ ev: "memory.undone", id: "n9", at: 4, title: "Works at night" });
    expect(g.err()).toContain("note: Undone: Works at night");
  });
  test("without the live screen the plain renderer marks the line the same way, and the next /memory undo goes to the line before", async () => {
    const f = fakeIO({ color: false });
    const r = new Renderer(f.io, { thinking: false });
    r.handle({ ev: "memory.remembered", id: "n1", scope: "user", title: "Uses a Mac", at: 1 });
    r.handle({ ev: "memory.remembered", id: "n2", scope: "project", title: "Deploys on Fridays", at: 2 });
    r.handle({ ev: "memory.undone", id: "n2", at: 2, title: "Deploys on Fridays" });
    expect(f.err().split("\n").filter((l) => l.includes("Remembered"))).toEqual(["Remembered: Uses a Mac   Undo: /memory undo", "Remembered: Deploys on Fridays   Undo: /memory undo", "Remembered: Deploys on Fridays   Undone"]);
    const l = new Hub({ "memory.undo": () => ({ ev: "memory.done" } as EngineEvent) });
    await undoRemembered(l, r.remembered);
    expect(l.commands("memory.undo")).toEqual([{ cmd: "memory.undo", id: "n1", at: 1 }]);
  });
  test("/memory undo undoes exactly the newest remembered change of the conversation, then the one before it", async () => {
    const r = new RememberedLines();
    r.hear({ ev: "memory.remembered", id: "n1", scope: "user", title: "Uses a Mac", at: 1 });
    r.hear({ ev: "memory.remembered", id: "n2", scope: "project", title: "Deploys on Fridays", at: 2 });
    r.hear({ ev: "memory.remembered", id: "n3", scope: "project", title: "Merged into a note" });
    const l = new Hub({ "memory.undo": () => ({ ev: "memory.done" } as EngineEvent) });
    expect(await undoRemembered(l, r)).toBe("");
    expect(l.commands("memory.undo")).toEqual([{ cmd: "memory.undo", id: "n2", at: 2 }]);
    r.hear({ ev: "memory.undone", id: "n2", at: 2, title: "Deploys on Fridays" });
    r.hear({ ev: "memory.undone", id: "n1", at: 9, title: "Uses a Mac" });
    await undoRemembered(l, r);
    expect(l.commands("memory.undo").at(-1)).toEqual({ cmd: "memory.undo", id: "n1", at: 1 });
    r.hear({ ev: "memory.undone", id: "n1", at: 1, title: "Uses a Mac" });
    expect(await undoRemembered(l, r)).toBe("There is nothing to undo.");
    expect(l.commands("memory.undo")).toHaveLength(2);
  });
  test("an undo the engine refuses is said, and the line stays undoable", async () => {
    const r = new RememberedLines();
    r.hear({ ev: "memory.remembered", id: "n1", scope: "user", title: "Uses a Mac", at: 1 });
    const l = new Hub({ "memory.undo": () => "Changed again since. Edit it in Memory." });
    expect(await undoRemembered(l, r)).toBe("Changed again since. Edit it in Memory.");
    await undoRemembered(l, r);
    expect(l.commands("memory.undo")).toEqual([{ cmd: "memory.undo", id: "n1", at: 1 }, { cmd: "memory.undo", id: "n1", at: 1 }]);
  });
  test("a computer that keeps no notes this way shows no rows", async () => {
    const t = scripted([]);
    expect(await memoryHubRows(t.kit(new FakeLink(() => "Unknown command.")))).toEqual([]);
  });
});

describe("/plugins", () => {
  const plugin = (over: Partial<PluginInfo>): PluginInfo => ({ id: "p", kind: "skill", name: "tidy", description: "Tidies.", enabled: true, source: "user", ...over });
  const plugins = (items: PluginInfo[]): EngineEvent => ({ ev: "plugins", items });
  test("a skill is switched with one press; a project's plugin asks for trust first", async () => {
    const list = plugins([plugin({}), plugin({ id: "q", kind: "plugin", name: "Release helper", source: "project", trusted: false })]);
    const l = new Hub({ plugins: [list], "plugin.toggle": [list] });
    const t = scripted([0, 1, "Trust this project", undefined]);
    await pluginsScreen(t.kit(l));
    expect(l.commands("plugin.toggle")).toEqual([{ cmd: "plugin.toggle", id: "p", enabled: false }]);
    const card = t.shown.find((s) => s.title === "Trust this project's plugin?")!;
    expect(card.frame.body).toEqual(["This project asks to use the plugin Release helper.", "It can run commands when the project is open."]);
    expect(l.commands("skill.review").filter((c) => c.id)).toEqual([{ cmd: "skill.review", id: "trust:plugin:Release helper", accept: true }]);
  });
  test("this project is the first row, with its trust; Enter asks the same question as at the start, and either answer replaces the saved one", async () => {
    const project = { id: "trust:folder:ab12", trusted: true, summary: "app", key: "k1" };
    const l = new Hub({ plugins: [plugins([plugin({})])], "skill.review": [{ ev: "skill.review", items: [], history: [], project } as EngineEvent] });
    const t = scripted([0, "Do not trust", undefined]);
    await pluginsScreen(t.kit(l));
    expect(t.shown[0]!.items[0]).toMatchObject({ label: "This project", hint: "Trusted" });
    const card = t.shown.find((s) => s.title === "Trust this project?")!;
    expect(card.items.map((i) => i.label)).toEqual(["Trust this project", "Do not trust"]);
    expect(card.frame.body).toEqual(["app", "navvied can read, edit and run files here."]);
    expect(l.commands("skill.review").filter((c) => c.id)).toEqual([{ cmd: "skill.review", id: "trust:folder:ab12", accept: false }]);
    expect(l.commands("plugin.toggle")).toEqual([]);
  });
  test("before the first turn a waiting project is asked about once; Esc answers nothing, and a folder that waits for nothing is not asked", async () => {
    const project = { id: "trust:folder:ab12", trusted: false, summary: "app", key: "k1" };
    const waiting = new Hub({ "skill.review": [{ ev: "skill.review", items: [{ id: project.id, kind: "trust", name: "This project", summary: project.summary }], history: [], project } as EngineEvent] });
    const esc = scripted([undefined]);
    await trustProjectFirst(esc.kit(waiting));
    expect(esc.shown.map((s) => s.title)).toEqual(["Trust this project?"]);
    expect(waiting.commands("skill.review").filter((c) => c.id)).toEqual([]);
    const yes = scripted(["Trust this project"]);
    await trustProjectFirst(yes.kit(waiting));
    expect(waiting.commands("skill.review").filter((c) => c.id)).toEqual([{ cmd: "skill.review", id: project.id, accept: true }]);
    const quiet = new Hub({}), none = scripted([]);
    await trustProjectFirst(none.kit(quiet));
    expect(none.shown).toEqual([]);
  });
  test("a turn asks again only when anything the project holds changed, though the card names only the folder", async () => {
    const summary = "app";
    let key = "k1";
    const review = (): EngineEvent => ({ ev: "skill.review", items: [{ id: "trust:folder:ab12", kind: "trust", name: "This project", summary }], history: [], project: { id: "trust:folder:ab12", trusted: false, summary, key } } as EngineEvent);
    const l = new Hub({ "skill.review": () => review() }), t = scripted([undefined, undefined]);
    const first = await trustProjectFirst(t.kit(l));
    expect(await trustProjectFirst(t.kit(l), first)).toBe(first);
    expect(t.shown).toHaveLength(1);
    key = "k2";
    await trustProjectFirst(t.kit(l), first);
    expect(t.shown).toHaveLength(2);
  });
  test("the question names the folder and says, in one line, what navvied can do there", async () => {
    const project = { id: "trust:folder:ab12", trusted: false, summary: "app", key: "k1" };
    const l = new Hub({ "skill.review": [{ ev: "skill.review", items: [{ id: project.id, kind: "trust", name: "This project", summary: project.summary }], history: [], project } as EngineEvent] }), t = scripted([undefined]);
    await trustProjectFirst(t.kit(l));
    expect(t.shown[0]!.frame.body).toEqual(["app", "navvied can read, edit and run files here."]);
  });
  test("in an untrusted project /plugins offers only the trust row, not each of the project's skills and plugins", async () => {
    const project = { id: "trust:folder:ab12", trusted: false, summary: "app", key: "k1" };
    const mine = plugin({}), theirs = plugin({ id: "q", kind: "plugin", name: "Release helper", source: "project", trusted: false });
    const l = new Hub({ plugins: [plugins([mine, theirs])], "skill.review": [{ ev: "skill.review", items: [], history: [], project } as EngineEvent] });
    const t = scripted([undefined]);
    await pluginsScreen(t.kit(l));
    expect(t.shown[0]!.items.map((i) => i.label)).toEqual(["This project", "on   skill  tidy", "Install a plugin"]);
  });
  test("installing shows what it brings and its fingerprint, and only Install fetches those files", async () => {
    const ask = { ev: "plugin.install", state: "ask", from: "/w/helper", name: "Release helper", hash: "3f2a9c61b07d44e28a15f3c991bc0000aaaa", brings: { skills: [], agents: [], commands: ["a", "b"], hooks: 1, mcp: [] } } as EngineEvent;
    const l = new Hub({ plugins: [plugins([])], "plugin.install": (c) => (c.fingerprint ? ({ ev: "plugin.install", state: "done", from: "/w/helper" } as EngineEvent) : ask) });
    const t = scripted([0, "Install", undefined], ["/w/helper"]);
    await pluginsScreen(t.kit(l));
    const dialog = t.shown.find((s) => s.title === "Install plugin")!;
    expect(dialog.frame.body).toEqual(expect.arrayContaining(["Release helper", "sha256 3f2a9c61 b07d44e2 8a15f3c9 91bc0000"]));
    expect(dialog.frame.body!.join("\n")).toContain("Adds 2 commands and 1 hook.");
    expect(l.commands("plugin.install").map((c) => c.fingerprint)).toEqual([undefined, "3f2a9c61b07d44e28a15f3c991bc0000aaaa"]);
    expect(t.shown.at(-1)!.frame.notice).toContain("Installed.");
  });
  test("a connected program is signed in to from its own screen: the link, waiting, and Connected", async () => {
    const mcp = plugin({ id: "m", kind: "mcp", name: "Example Service" });
    const l = new Hub({ plugins: [plugins([mcp])], "mcp.tools": [{ ev: "mcp.tools", query: "", items: [{ server: "Example Service", name: "a", tool: "a", description: "", signature: "" }], total: 1 }], "mcp.resources": [{ ev: "mcp.resources", items: [] }], "mcp.prompts": [{ ev: "mcp.prompts", items: [] }] },
      { "mcp.signin": [{ ev: "mcp.signin", server: "Example Service", state: "waiting", url: "https://example.com/sign-in?code=ABCD-1234" }] });
    const opened: string[] = [];
    const t = scripted([0, "Sign in", { label: undefined, before: () => l.emit({ ev: "mcp.signin", server: "Example Service", state: "done" }) }, undefined, undefined]);
    (t.io as { system: unknown }).system = { open: (u: string) => opened.push(u), copy: async () => true };
    await pluginsScreen(t.kit(l));
    const wait = t.shown.find((s) => s.title === "Connect Example Service")!;
    expect(wait.frame.body).toEqual(expect.arrayContaining(["Sign in to let navvied use Example Service.", "Waiting for you to finish in your browser."]));
    expect(opened).toEqual(["https://example.com/sign-in?code=ABCD-1234"]);
    expect(t.shown.flatMap((x) => x.frame.notice ?? [])).toEqual(["Connected to Example Service.", "navvied found 1 tool, 0 resources and 0 prompts."]);
  });
  test("a failed sign-in says so and offers to try again", async () => {
    const mcp = plugin({ id: "m", kind: "mcp", name: "Example Service" });
    const l = new Hub({ plugins: [plugins([mcp])] }, { "mcp.signin": [{ ev: "mcp.signin", server: "Example Service", state: "failed", reason: "The page was closed before access was allowed." }] });
    const t = scripted([0, "Sign in", "Cancel", undefined, undefined]);
    await pluginsScreen(t.kit(l));
    const fail = t.shown.find((s) => s.frame.body?.includes("Sign-in did not finish."))!;
    expect(fail.frame.body).toContain("The page was closed before access was allowed.");
    expect(fail.items.map((i) => i.label)).toEqual(["Try again", "Cancel"]);
  });
});

describe("/agents", () => {
  const a2a = (tokens: object[]): EngineEvent => ({ ev: "a2a", peers: [], tokens, syncSeconds: 2 } as EngineEvent);
  test("it lists who may ask, makes a token that is shown once, and asks before it takes access back", async () => {
    let tokens: object[] = [{ name: "Sam", createdAt: 1 }];
    const l = new Hub({ "a2a.list": (() => a2a(tokens)) as never, "a2a.token.add": (c) => { tokens = [...tokens, { name: c.name, createdAt: 2 }]; return { ev: "a2a.token", name: c.name as string, token: "nva-4f9c" } as EngineEvent; }, "a2a.token.revoke": (c) => { tokens = tokens.filter((t) => (t as { name: string }).name !== c.name); return a2a(tokens); } });
    const t = scripted(["Create access token", "Done", 0, "Revoke", undefined], ["Build server"]);
    await agentsScreen(t.kit(l));
    expect(t.shown[0]!.items.map((i) => `${i.label}|${i.hint ?? ""}`)).toEqual(["Sam|Not asked yet", "Create access token|"]);
    const made = t.shown.find((s) => s.title === "New access token" && s.items.length)!;
    expect(made.frame.body).toEqual(["Give this token to the other agent's owner.", "", "nva-4f9c", "", expect.stringContaining("Shown once. Copy it now.")]);
    expect(t.shown.find((s) => s.title === "Revoke access for Sam?")!.frame.body).toEqual(["It can no longer ask this navvied."]);
    expect(l.commands("a2a.token.revoke")).toEqual([{ cmd: "a2a.token.revoke", name: "Sam" }]);
  });
  test("with no agents it says so", async () => {
    const t = scripted([undefined]);
    await agentsScreen(t.kit(new FakeLink(() => a2a([]))));
    expect(t.shown[0]!.frame.body).toEqual(["No other agents."]);
  });
});
