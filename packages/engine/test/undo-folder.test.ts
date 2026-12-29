import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Checkpoints, forgetCheckpoints } from "../src/index.ts";
import { FolderCopies } from "../src/folder-copies.ts";
import { cleanupAll, prompt, rig, type Step } from "./helpers.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
const tmp = (): string => { const d = realpathSync(mkdtempSync(join(tmpdir(), "navvied-undo-"))); dirs.push(d); return d; };
afterAll(hook("undo removes what it made", async () => { await cleanupAll(); await removeTrees(dirs); }), HOOK_MS);
const put = (dir: string, name: string, text: string | Uint8Array): void => { mkdirSync(join(dir, name, ".."), { recursive: true }); writeFileSync(join(dir, name), text); };
const read = (dir: string, name: string): string => readFileSync(join(dir, name), "utf8");
const store = (extra: { dir?: string; limit?: number; home?: string } = {}): Checkpoints => new Checkpoints({ dir: join(tmp(), "cp"), session: "s", repositoryOf: () => undefined, ...extra });
const changesOf = (c: Checkpoints, id: string): string[] => c.preview(id)!.map((x) => `${x.change} ${x.path}`).sort();

describe("undo in a folder without git", () => {
  test("whatever changed the files, they come back byte for byte: changed, deleted and new ones", () => {
    const d = tmp(), c = store(), bytes = new Uint8Array([0, 255, 13, 10, 200]);
    put(d, "a.txt", "one\r\n"); put(d, "deep/pic.bin", bytes); put(d, "gone.txt", "gone"); put(d, "node_modules/x.js", "x"); put(d, "run.sh", "#!/bin/sh\n"); chmodSync(join(d, "run.sh"), 0o755);
    const cp = c.begin("make it blue", [d]);
    put(d, "a.txt", "two"); put(d, "deep/pic.bin", "text"); rmSync(join(d, "gone.txt")); rmSync(join(d, "run.sh")); put(d, "new/page.html", "new"); put(d, "node_modules/y.js", "y");
    expect(changesOf(c, cp.id)).toEqual(["recreate gone.txt", "recreate run.sh", `remove ${join("new", "page.html")}`, "revert a.txt", `revert ${join("deep", "pic.bin")}`].sort());
    expect(c.restore(cp.id)!.errors).toEqual([]);
    expect([read(d, "a.txt"), read(d, "gone.txt"), existsSync(join(d, "new/page.html")), existsSync(join(d, "node_modules/y.js"))]).toEqual(["one\r\n", "gone", false, true]);
    expect(new Uint8Array(readFileSync(join(d, "deep/pic.bin")))).toEqual(bytes);
    if (process.platform !== "win32") expect(statSync(join(d, "run.sh")).mode & 0o777).toBe(0o755);
    expect(changesOf(c, cp.id)).toEqual([]);
  });

  test("a restore can itself be undone, and another start of the engine still knows the points", () => {
    const d = tmp(), dir = join(tmp(), "cp");
    put(d, "a.txt", "one");
    const cp = store({ dir }).begin("x", [d]);
    put(d, "a.txt", "two"); put(d, "b.txt", "new");
    const back = store({ dir }).restore(cp.id)!;
    store({ dir }).restore(back.undoId!);
    expect([read(d, "a.txt"), read(d, "b.txt")]).toEqual(["two", "new"]);
  });

  test.skipIf(process.platform === "win32")("a link put in the place of a file or a folder never carries the undo outside the folder", () => {
    const d = tmp(), outside = tmp(), c = store();
    put(d, "a.txt", "one"); put(d, "sub/b.txt", "two"); put(outside, "a.txt", "theirs"); put(outside, "b.txt", "theirs");
    const cp = c.begin("x", [d]);
    rmSync(join(d, "a.txt")); symlinkSync(join(outside, "a.txt"), join(d, "a.txt"));
    rmSync(join(d, "sub"), { recursive: true }); symlinkSync(outside, join(d, "sub"));
    expect(c.restore(cp.id)!.errors.join()).toContain("could not restore");
    expect([read(outside, "a.txt"), read(outside, "b.txt"), readdirSync(outside).length]).toEqual(["theirs", "theirs", 2]);
    expect([read(d, "a.txt"), lstatSync(join(d, "a.txt")).isSymbolicLink()]).toEqual(["one", false]);
  });

  test("a file that was only touched is no change", () => {
    const d = tmp(), c = store();
    put(d, "a.txt", "same");
    const cp = c.begin("x", [d]);
    rmSync(join(d, "a.txt")); put(d, "a.txt", "same");
    expect(changesOf(c, cp.id)).toEqual([]);
  });

  test("the home folder is never walked: only the files the agent changes there are kept", () => {
    const home = tmp(), c = store({ home });
    put(home, "private/diary.txt", "mine"); put(home, "site/index.html", "old");
    const cp = c.begin("x", [home]);
    expect(c.list()).toEqual([]);
    c.add(cp, join(home, "site/index.html")); c.add(cp, join(home, "site/new.css"));
    put(home, "site/index.html", "new"); put(home, "site/new.css", "a{}"); put(home, "private/diary.txt", "mine too");
    expect(changesOf(c, cp.id)).toEqual(["remove new.css", "revert index.html"]);
    c.restore(cp.id);
    expect([read(home, "site/index.html"), existsSync(join(home, "site/new.css")), read(home, "private/diary.txt")]).toEqual(["old", false, "mine too"]);
  });

  test("a folder with too much in it keeps only the files the agent changes, and removes nothing it does not know", () => {
    const d = tmp(), c = store();
    for (let i = 0; i < 2_100; i++) writeFileSync(join(d, `f${i}.txt`), "x");
    const cp = c.begin("x", [d]);
    c.add(cp, join(d, "f1.txt"));
    writeFileSync(join(d, "f1.txt"), "changed"); writeFileSync(join(d, "other.txt"), "the person's");
    expect(changesOf(c, cp.id)).toEqual(["revert f1.txt"]);
  });

  test("two changes of the same length within one step of the computer's clock are two states", () => {
    const d = tmp(), copies = new FolderCopies(join(tmp(), "copies"), tmp());
    const kept = Array.from({ length: 300 }, (_, i) => { put(d, "a.txt", String(1_000 + i)); return copies.whole(d)!; });
    expect(kept.map((id) => copies.text(id, "a.txt"))).toEqual(kept.map((_, i) => String(1_000 + i)));
  });

  test("the copies are readable by the person only, are kept once, go with the points that used them, and go with the conversation", () => {
    const d = tmp(), dir = join(tmp(), "cp"), c = store({ dir, limit: 2 }), copies = join(dir, "s.copies");
    put(d, "a.txt", "1"); put(d, "b.txt", "same");
    for (const n of ["2", "3", "4"]) { c.begin(n, [d]); put(d, "a.txt", n); }
    if (process.platform !== "win32") expect(statSync(copies).mode & 0o777).toBe(0o700);
    expect(readdirSync(copies).filter((n) => n.endsWith(".json"))).toHaveLength(2);
    expect(readdirSync(copies).filter((n) => !n.endsWith(".json"))).toHaveLength(3);
    forgetCheckpoints(dir, "s");
    expect(existsSync(copies)).toBe(false);
  });
});

describe("the agent undoes", () => {
  test("in words a beginner uses, the files come back exactly, one message further each time, and it is offered only once there is something to undo", async () => {
    const d = tmp();
    put(d, "a.txt", "blue\n");
    const change = (to: string): Step => ({ calls: [{ name: "Bash", args: { command: `echo ${to} > a.txt` } }] });
    const steps: Step[] = [change("green"), { text: "green" }, change("red"), { text: "red" }, { calls: [{ name: "Undo", args: {} }] }, { text: "back" }, { calls: [{ name: "Undo", args: {} }] }, { text: "back" }, { calls: [{ name: "Undo", args: {} }] }, { text: "nothing" }];
    const r = rig((_, n) => steps[n]!, { cwd: d, checkpoints: store() });
    const say = async (text: string): Promise<string> => { await r.turn(prompt(text, { mode: "bypass" })); return read(d, "a.txt").trim(); };
    expect([await say("gren pls"), await say("no red"), await say("put it bak like before"), await say("one more bak"), await say("again")]).toEqual(["green", "red", "green", "blue", "blue"]);
    expect(r.provider.requests[0]!.tools.map((t) => t.name)).not.toContain("Undo");
    expect(r.provider.requests[2]!.tools.map((t) => t.name)).toContain("Undo");
    const said = r.of("tool").filter((e) => e.name === "Undo" && e.status === "done").map((e) => e.output);
    expect(said[0]).toContain("put back: a.txt");
    expect(said[2]).toContain("Nothing to undo");
    r.cleanup();
  });
});
