import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { devicesPath } from "../src/config.ts";
import { main } from "../src/main.ts";
import { fakeIO, until } from "./helpers.ts";
import { DeviceStore } from "../src/devices.ts";
import { KEY_CONFIRM_MS, createPairing, newCode, type Decision, type PairLine, type Pairing } from "../src/pairing.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), "navvied-pair-")); dirs.push(d); return d; };
afterAll(hook("pairing removes what it made", async () => { await removeTrees(dirs);; }), HOOK_MS);

const SITE = "https://navvied.com";
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 10));

function watch(pairing: Pairing, id: string, origin: string = SITE, written = true) {
  const lines: PairLine[] = [];
  let end: () => void = () => {};
  const closed = new Promise<void>((r) => { end = r; });
  const follow = pairing.follow(id, origin);
  if (!follow) throw new Error("unknown request");
  const stop = follow({ write: (line) => { lines.push(line); return written; }, close: () => end() });
  return { lines, closed, stop };
}

async function outcome(pairing: Pairing, id: string): Promise<PairLine> {
  const w = watch(pairing, id);
  await w.closed;
  return w.lines.at(-1)!;
}

const keyOf = (line: PairLine): string => {
  if (line.state !== "allowed" || !line.key) throw new Error(`no key in ${line.state}`);
  return line.key;
};

function held() {
  let say: (d: Decision) => void = () => {};
  const answer = (): Promise<Decision> => new Promise<Decision>((r) => { say = r; });
  return { answer, say: async (d: Decision) => { say(d); await tick(); } };
}

function rig(answer: Decision | (() => Promise<Decision>), extra: { now?: () => number; waitMs?: number } = {}) {
  const path = join(temp(), "devices.json");
  const store = new DeviceStore(path);
  const asked: { origin: string; code: string }[] = [];
  const pairing = createPairing({ store, allowed: new Set([SITE]), ask: async (q) => { asked.push(q); return typeof answer === "function" ? answer() : answer; }, ...extra });
  return { pairing, store, path, asked };
}

describe("codes", () => {
  test("eight characters in two groups, without the letters people mix up", () => {
    for (let i = 0; i < 200; i++) expect(newCode()).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
  });
});

describe("a website asking to use this engine", () => {
  test("is shown to the person with the same code the page gets, and on 'yes, remember' gets a key once", async () => {
    const r = rig("always");
    const first = r.pairing.request(SITE);
    if (!first.ok) throw new Error("refused");
    expect(first.expiresIn).toBe(120);
    await tick();
    expect(r.asked).toEqual([{ origin: SITE, code: first.code }]);
    const key = keyOf(await outcome(r.pairing, first.id));
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.pairing.accepts(key)).toBe(true);
    expect(await outcome(r.pairing, first.id)).toEqual({ state: "allowed" });
  });
  test("'yes, this time' works now but is forgotten with the program; 'always' survives a restart without storing the key", async () => {
    const a = rig("once");
    const one = a.pairing.request(SITE);
    if (!one.ok) throw new Error("refused");
    await tick();
    const keyOnce = keyOf(await outcome(a.pairing, one.id));
    expect(a.pairing.accepts(keyOnce)).toBe(true);
    expect(a.store.list()).toMatchObject([{ kind: "site", label: SITE }]);
    expect(rig("once").pairing.accepts(keyOnce)).toBe(false);

    const b = rig("always");
    const two = b.pairing.request(SITE);
    if (!two.ok) throw new Error("refused");
    await tick();
    const key = keyOf(await outcome(b.pairing, two.id));
    expect(b.pairing.accepts(key)).toBe(true);
    const again = createPairing({ store: new DeviceStore(b.path), allowed: new Set([SITE]), ask: async () => "no" });
    expect(again.accepts(key)).toBe(true);
    expect(readFileSync(b.path, "utf8")).not.toContain(key);
    if (process.platform !== "win32") expect(statSync(b.path).mode & 0o777).toBe(0o600);
  });
  test("'yes, this time' is one row every program lists and may remove, and it ends with the program that holds it", async () => {
    const path = join(temp(), "devices.json"), program = join(temp(), "holds-once.ts");
    writeFileSync(program, `import { DeviceStore } from ${JSON.stringify(join(import.meta.dir, "../src/devices.ts"))};\nconst store = new DeviceStore(process.argv[2]!);\nfor (const id of ["first", "second"]) store.holdForThisRun({ id, kind: "site", label: id, createdAt: 1 });\nconsole.log("held");\nawait Bun.stdin.text();\n`);
    const holder = Bun.spawn([process.execPath, program, path], { stdin: "pipe", stdout: "pipe", stderr: "inherit", env: process.env });
    try {
      expect(new TextDecoder().decode((await holder.stdout.getReader().read()).value)).toBe("held\n");
      const here = new DeviceStore(path);
      expect(here.list().map((d) => d.id)).toEqual(["first", "second"]);
      expect(here.remove("first")).toBe(true);
      expect([new DeviceStore(path).stateOf("first"), here.stateOf("second")]).toEqual(["removed", "allowed"]);
    } finally { holder.stdin.end(); await holder.exited; }
    expect(new DeviceStore(path).list()).toEqual([]);
    expect(new DeviceStore(path).originBook.allows(["second"])).toBe(false);
  });

  test("a list that cannot be read lets nobody in, one allowed for this time included", () => {
    const path = join(temp(), "devices.json"), store = new DeviceStore(path);
    store.holdForThisRun({ id: "now", kind: "site", label: "now", createdAt: 1 });
    expect(store.originBook.allows(["now"])).toBe(true);
    writeFileSync(path, "{ not a list");
    expect([store.stateOf("now"), store.originBook.allows(["now"])]).toEqual(["unknown", false]);
  });

  test("'no' gives no key", async () => {
    const r = rig("no");
    const q = r.pairing.request(SITE);
    if (!q.ok) throw new Error("refused");
    await tick();
    expect(await outcome(r.pairing, q.id)).toEqual({ state: "denied" });
  });
  test("a website that is not served, or that sends no origin, is refused and the person is never asked", async () => {
    const r = rig("always");
    expect(r.pairing.request("https://evil.example")).toEqual({ ok: false, status: 403 });
    expect(r.pairing.request(null)).toEqual({ ok: false, status: 403 });
    await tick();
    expect(r.asked).toHaveLength(0);
  });
  test("only the website that asked can read the answer, and an unknown request gives nothing", async () => {
    const r = rig("always");
    const q = r.pairing.request(SITE);
    if (!q.ok) throw new Error("refused");
    await tick();
    expect(r.pairing.follow(q.id, "https://evil.example")).toBeUndefined();
    expect(r.pairing.follow(q.id, null)).toBeUndefined();
    expect(r.pairing.follow("nope", SITE)).toBeUndefined();
  });
  test("a watcher hears 'waiting' with the seconds left at once, then exactly one more line the moment the person answers", async () => {
    let now = 0;
    const h = held();
    const r = rig(h.answer, { now: () => now, waitMs: 90_000 });
    const q = r.pairing.request(SITE);
    if (!q.ok) throw new Error("refused");
    now = 30_500;
    const w = watch(r.pairing, q.id);
    expect(w.lines).toEqual([{ state: "waiting", expiresIn: 60 }]);
    await h.say("once");
    await w.closed;
    expect(w.lines).toHaveLength(2);
    expect(r.pairing.accepts(keyOf(w.lines[1]!))).toBe(true);
  });
  test("a request nobody answers expires, and the watcher is told without asking", async () => {
    const r = rig(() => new Promise<Decision>(() => {}), { waitMs: 20 });
    const q = r.pairing.request(SITE);
    if (!q.ok) throw new Error("refused");
    const w = watch(r.pairing, q.id);
    await w.closed;
    expect(w.lines.map((l) => l.state)).toEqual(["waiting", "expired"]);
    expect(await outcome(r.pairing, q.id)).toEqual({ state: "expired" });
  });
  test("a watcher that stopped gets nothing more, and the next one gets the key", async () => {
    const h = held();
    const r = rig(h.answer);
    const q = r.pairing.request(SITE);
    if (!q.ok) throw new Error("refused");
    const gone = watch(r.pairing, q.id);
    gone.stop();
    await h.say("once");
    expect(gone.lines).toHaveLength(1);
    expect(r.pairing.accepts(keyOf(await outcome(r.pairing, q.id)))).toBe(true);
  });
  test("a key that could not be written is not taken", async () => {
    const r = rig("once");
    const q = r.pairing.request(SITE);
    if (!q.ok) throw new Error("refused");
    await tick();
    watch(r.pairing, q.id, SITE, false);
    expect(r.pairing.accepts(keyOf(await outcome(r.pairing, q.id)))).toBe(true);
  });
  test("a newer watcher replaces the older one: one request holds one watcher, and only it gets the key", async () => {
    const h = held();
    const r = rig(h.answer);
    const q = r.pairing.request(SITE);
    if (!q.ok) throw new Error("refused");
    const first = watch(r.pairing, q.id);
    const second = watch(r.pairing, q.id);
    await first.closed;
    first.stop();
    await h.say("once");
    await second.closed;
    expect(first.lines).toHaveLength(1);
    expect(r.pairing.accepts(keyOf(second.lines[1]!))).toBe(true);
  });
  test("a key nobody collected before the time ran out stops working, also a remembered one", async () => {
    for (const decision of ["once", "always"] as const) {
      let given = "";
      const r = rig(decision, { waitMs: 40 });
      const q = r.pairing.request(SITE);
      if (!q.ok) throw new Error("refused");
      await tick();
      r.pairing.follow(q.id, SITE)!({ write: (line) => { if (line.state === "allowed") given = line.key ?? ""; return false; }, close: () => {} });
      await until(() => { const w = watch(r.pairing, q.id, SITE, false); return w.lines[0]?.state === "expired"; });
      expect(r.pairing.accepts(given)).toBe(false);
      expect(r.store.list()).toHaveLength(0);
    }
  });
  for (const decision of ["once", "always"] as const) {
    test(`'${decision}': a key is kept only once the page uses it, and a line that was only queued leaves nothing behind`, async () => {
      let now = 1_000;
      const taken = async () => {
        const r = rig(decision, { now: () => now });
        const q = r.pairing.request(SITE);
        if (!q.ok) throw new Error("refused");
        await tick();
        return { r, key: keyOf(await outcome(r.pairing, q.id)) };
      };
      const used = await taken();
      expect(used.r.store.list()).toHaveLength(0);
      now += KEY_CONFIRM_MS;
      expect(used.r.pairing.accepts(used.key)).toBe(true);
      expect(used.r.store.list()).toHaveLength(1);
      now += 10 * KEY_CONFIRM_MS;
      expect(used.r.pairing.accepts(used.key)).toBe(true);
      const dropped = await taken();
      now += KEY_CONFIRM_MS + 1;
      expect(dropped.r.pairing.accepts(dropped.key)).toBe(false);
      expect(dropped.r.pairing.admission(dropped.key).state()).toBe("removed");
      expect(dropped.r.store.list()).toHaveLength(0);
    });
  }
  test("the time to use a key is one named minute", () => {
    expect(KEY_CONFIRM_MS).toBe(60_000);
  });
  test("a key that cannot be kept just now is refused, and works once the list can be saved again", async () => {
    const r = rig("always");
    const q = r.pairing.request(SITE);
    if (!q.ok) throw new Error("refused");
    await tick();
    const key = keyOf(await outcome(r.pairing, q.id));
    writeFileSync(r.path, "{ half");
    expect(r.pairing.accepts(key)).toBe(false);
    rmSync(r.path);
    expect(r.pairing.accepts(key)).toBe(true);
    expect(r.store.list()).toHaveLength(1);
  });
  test("a request that is withdrawn closes the question, lets the next one be asked, and gives nothing even if the person says yes later", async () => {
    const answers: ((d: Decision) => void)[] = [], signals: AbortSignal[] = [];
    const path = join(temp(), "devices.json");
    const store = new DeviceStore(path);
    const pairing = createPairing({ store, allowed: new Set([SITE]), ask: (_q, withdrawn) => new Promise<Decision>((done) => { answers.push(done); signals.push(withdrawn); }) });
    const first = pairing.request(SITE);
    if (!first.ok) throw new Error("refused");
    const w = watch(pairing, first.id);
    expect(pairing.withdraw(first.id, "https://evil.example")).toBe(false);
    expect(pairing.withdraw(first.id, null)).toBe(false);
    expect(pairing.withdraw("nope", SITE)).toBe(false);
    expect(pairing.withdraw(first.id, SITE)).toBe(true);
    await w.closed;
    expect(w.lines.map((l) => l.state)).toEqual(["waiting", "expired"]);
    expect(signals[0]!.aborted).toBe(true);
    const second = pairing.request(SITE);
    expect(second.ok).toBe(true);
    answers[0]!("always");
    await tick();
    expect(await outcome(pairing, first.id)).toEqual({ state: "expired" });
    expect(pairing.request(SITE)).toEqual({ ok: false, status: 429 });
    expect(store.list()).toHaveLength(0);
  });
  test("withdrawing after a yes drops a key the page has not used", async () => {
    const r = rig("always");
    const q = r.pairing.request(SITE);
    if (!q.ok) throw new Error("refused");
    await tick();
    const key = keyOf(await outcome(r.pairing, q.id));
    expect(r.pairing.withdraw(q.id, SITE)).toBe(true);
    expect(r.pairing.accepts(key)).toBe(false);
    expect(r.store.list()).toHaveLength(0);
  });
  test("old requests are forgotten, so the list of them stays small", async () => {
    let now = 0;
    const r = rig("no", { now: () => now });
    const ids: string[] = [];
    for (let i = 0; i < 80; i++) {
      now += 61_000;
      const q = r.pairing.request(SITE);
      if (!q.ok) throw new Error("refused");
      ids.push(q.id);
      await new Promise((done) => setTimeout(done, 0));
    }
    expect(r.pairing.follow(ids[0]!, SITE)).toBeUndefined();
    expect(r.pairing.follow(ids.at(-1)!, SITE)).toBeDefined();
  });
  test("one question at a time: a second request while one is open is turned away, so nobody can flood the terminal", async () => {
    const r = rig(() => new Promise<Decision>(() => {}));
    expect(r.pairing.request(SITE).ok).toBe(true);
    expect(r.pairing.request(SITE)).toEqual({ ok: false, status: 429 });
  });
  test("asking again and again is limited", async () => {
    const r = rig("no");
    let refused = 0;
    for (let i = 0; i < 12; i++) { const q = r.pairing.request(SITE); await tick(); if (!q.ok) refused++; }
    expect(refused).toBeGreaterThan(0);
  });
  test("a key nobody was given is not accepted", () => {
    expect(rig("always").pairing.accepts("x".repeat(43))).toBe(false);
  });
});

describe("the device list", () => {
  test("starting any command erases the shared secrets an earlier version left in the list, and opening the list does not", async () => {
    const state = temp();
    const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state };
    const path = devicesPath(env);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ devices: [{ id: "old", kind: "relay", label: "Phone", secret: "an-old-shared-secret", createdAt: 1 }, { id: "web", kind: "site", label: SITE, keyHash: "h", createdAt: 2 }] }));
    expect(new DeviceStore(path).list().map((d) => d.id)).toEqual(["web"]);
    expect(readFileSync(path, "utf8")).toContain("an-old-shared-secret");
    expect(await main(["version"], fakeIO({ env }).io)).toBe(0);
    expect(readFileSync(path, "utf8")).not.toContain("an-old-shared-secret");
    expect(new DeviceStore(path).list().map((d) => d.id)).toEqual(["web"]);
  });

  test("a list that cannot be read for a moment admits nobody, keeps nothing of that moment, and is never written over", () => {
    const path = join(temp(), "devices.json");
    const store = new DeviceStore(path);
    store.add({ id: "a", kind: "site", label: SITE, keyHash: "ha", createdAt: 1 });
    store.add({ id: "b", kind: "site", label: SITE, keyHash: "hb", createdAt: 2 });
    const whole = readFileSync(path, "utf8");
    writeFileSync(path, whole.slice(0, 20));
    expect(store.byKeyHash("ha")).toBeUndefined();
    expect(store.stateOf("a")).toBe("unknown");
    expect(() => store.add({ id: "c", kind: "site", label: SITE, keyHash: "hc", createdAt: 3 })).toThrow("is damaged, so navvied did not use it or change it");
    expect(readFileSync(path, "utf8")).toBe(whole.slice(0, 20));
    writeFileSync(path, whole);
    expect(store.list().map((d) => d.id)).toEqual(["a", "b"]);
    expect([store.stateOf("a"), store.stateOf("z")]).toEqual(["allowed", "removed"]);
  });

  test("when the folder cannot be watched, whoever first sees a removal tells everyone who waits for it", () => {
    const path = join(temp(), "devices.json");
    const here = new DeviceStore(path, () => { throw new Error("no more watches"); });
    here.add({ id: "a", kind: "site", label: SITE, keyHash: "ha", createdAt: 1 });
    let told = 0;
    here.whenRemoved("a", () => { told++; });
    new DeviceStore(path).remove("a");
    expect(here.byKeyHash("ha")).toBeUndefined();
    expect(here.remove("a")).toBe(false);
    expect(told).toBe(1);
  });

  test("one listener that fails does not keep the others from being told", () => {
    const store = new DeviceStore(join(temp(), "devices.json"));
    store.add({ id: "a", kind: "site", label: SITE, keyHash: "ha", createdAt: 1 });
    let told = 0;
    store.whenRemoved("a", () => { throw new Error("this one fails"); });
    store.whenRemoved("a", () => { told++; });
    expect(() => store.remove("a")).not.toThrow();
    expect(told).toBe(1);
  });

  test("while another program is saving the list, the last-use stamp fails nothing and forgetting a device already gone needs no save", async () => {
    const path = join(temp(), "devices.json");
    const store = new DeviceStore(path);
    store.add({ id: "a", kind: "site", label: SITE, keyHash: "ha", createdAt: 1 });
    const script = join(temp(), "holder.ts");
    writeFileSync(script, `import { lockedChange } from ${JSON.stringify(join(import.meta.dir, "..", "..", "engine", "src", "state-file.ts"))};\nimport { readSync, writeSync } from "node:fs";\nlockedChange(process.argv[2]!, () => { writeSync(1, "held"); readSync(0, new Uint8Array(1)); });\n`);
    const holder = Bun.spawn([process.execPath, script, path], { stdin: "pipe", stdout: "pipe", stderr: "inherit", env: process.env });
    try {
      await holder.stdout.getReader().read();
      expect(() => store.touch("a", 9)).not.toThrow();
      expect(store.remove("never-was")).toBe(false);
    } finally { holder.stdin.write("go"); await holder.stdin.end(); await holder.exited; }
  }, 30_000);

  test("when watching the folder fails, that is said, so nobody believes a removal elsewhere is still noticed at once", async () => {
    const said: string[] = [];
    const hear = (warning: Error): void => { said.push(warning.message); };
    process.on("warning", hear);
    try {
      const store = new DeviceStore(join(temp(), "devices.json"), () => { throw new Error("no more watches"); });
      store.add({ id: "a", kind: "site", label: SITE, keyHash: "ha", createdAt: 1 });
      store.whenRemoved("a", () => undefined);
      await tick();
      expect(said.join(" ")).toContain("cannot be watched");
    } finally { process.off("warning", hear); }
  });

  test("two programs on one list: a device one of them removed stays removed, and neither erases what the other added", () => {
    const path = join(temp(), "devices.json");
    const app = new DeviceStore(path);
    app.add({ id: "old", kind: "site", label: SITE, keyHash: "old-hash", createdAt: 1 });
    const terminal = new DeviceStore(path);
    expect(terminal.remove("old")).toBe(true);
    terminal.add({ id: "new", kind: "relay", label: "Phone", publicKey: "p", createdAt: 2 });
    expect(app.byKeyHash("old-hash")).toBeUndefined();
    app.touch("old", 5);
    app.update("old", { label: "back" });
    app.add({ id: "third", kind: "site", label: SITE, keyHash: "third-hash", createdAt: 3 });
    expect(new DeviceStore(path).list().map((d) => d.id)).toEqual(["new", "third"]);
    expect(app.list().map((d) => d.id)).toEqual(["new", "third"]);
  });

  test("is kept, can lose a device, and survives a damaged file", () => {
    const path = join(temp(), "d", "devices.json");
    const store = new DeviceStore(path);
    store.add({ id: "a", kind: "site", label: SITE, keyHash: "h", createdAt: 1 });
    store.add({ id: "b", kind: "relay", label: "Ana's phone", publicKey: "p", createdAt: 2 });
    expect(new DeviceStore(path).list().map((d) => d.id)).toEqual(["a", "b"]);
    expect(store.remove("a")).toBe(true);
    expect(store.remove("a")).toBe(false);
    expect(new DeviceStore(path).list().map((d) => d.id)).toEqual(["b"]);
    expect(existsSync(`${path}.${process.pid}.tmp`)).toBe(false);
    rmSync(path);
    expect(new DeviceStore(path).list()).toEqual([]);
  });

  test("a damaged device list is said once per stamp and stays unknown until the file changes", async () => {
    const dir = temp();
    const path = join(dir, "devices.json");
    writeFileSync(path, "{ broken");
    const said: string[] = [];
    const hear = (warning: Error): void => { said.push(warning.message); };
    process.on("warning", hear);
    try {
      const store = new DeviceStore(path);
      expect([store.stateOf("x"), store.stateOf("x"), store.stateOf("x")]).toEqual(["unknown", "unknown", "unknown"]);
      await new Promise((done) => setImmediate(done));
      expect(said.length).toBe(1);
      writeFileSync(path, "[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]");
      expect(store.stateOf("x")).toBe("unknown");
      await new Promise((done) => setImmediate(done));
      expect(said.length).toBe(2);
    } finally { process.off("warning", hear); }
  });

  test("every change on a damaged device list names the damaged file only", () => {
    const dir = temp();
    const path = join(dir, "devices.json");
    writeFileSync(path, "{ broken");
    const store = new DeviceStore(path);
    let thrown: unknown;
    try { store.remove("a"); } catch (error) { thrown = error; }
    expect((thrown as Error).message).toContain("devices.json is damaged, so navvied did not use it or change it. Fix it or remove it.");
  });
});
