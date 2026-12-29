import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sideBySide } from "../src/side-by-side.ts";
import { syntaxOf } from "../src/tools/still-parses.ts";
import { READ_MOST, withinBudget } from "../src/tools/util.ts";
import { cleanupAll, prompt, rig } from "./helpers.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
const tmp = (): string => { const d = realpathSync(mkdtempSync(join(tmpdir(), "navvied-big-"))); dirs.push(d); return d; };
afterAll(hook("big steps remove what they made", async () => { await cleanupAll(); await removeTrees(dirs); }), HOOK_MS);
const call = (name: string, id = name) => ({ id, name, arguments: "{}" });
const numbered = (lines: number): string => Array.from({ length: lines }, (_, i) => `${String(i + 1).padStart(6)}\tline ${i + 1} of the page`).join("\n");

describe("calls sent together", () => {
  test("neighbours that only look run side by side; a change waits for what stands before it and holds what stands after it", () => {
    const calls = [call("Read", "a"), call("Grep", "b"), call("Edit", "c"), call("Edit", "d"), call("Read", "e"), call("Read", "f")];
    expect(sideBySide(calls, (c) => c.name === "Read" || c.name === "Grep").map((g) => g.map((c) => c.id))).toEqual([["a", "b"], ["c"], ["d"], ["e", "f"]]);
    expect(sideBySide([], () => true)).toEqual([]);
  });

  test("reads, edits and a last read in one answer: every result comes back in order, and the last read sees the edits", async () => {
    const d = tmp();
    for (const n of ["a.txt", "b.txt"]) writeFileSync(join(d, n), `old ${n}\n`);
    const file = (n: string) => ({ file_path: join(d, n) });
    const r = rig((_req, n) => (n === 0 ? { calls: [
      { name: "Read", args: file("a.txt") }, { name: "Read", args: file("b.txt") },
      { name: "Edit", args: { ...file("a.txt"), old_string: "old", new_string: "new" } },
      { name: "Edit", args: { ...file("b.txt"), old_string: "not there", new_string: "x" } },
      { name: "Edit", args: { ...file("b.txt"), old_string: "old", new_string: "new" } },
      { name: "Read", args: file("b.txt") },
    ] } : { text: "done" }), { cwd: d });
    await r.turn(prompt("change both", { qid: "q", mode: "bypass" }));
    const results = r.provider.requests[1]!.messages.filter((m) => m.role === "tool").map((m) => String(m.content));
    expect(results).toHaveLength(6);
    expect(results[3]).toStartWith("Error:");
    expect(results[5]).toContain("new b.txt");
    expect([readFileSync(join(d, "a.txt"), "utf8"), readFileSync(join(d, "b.txt"), "utf8")]).toEqual(["new a.txt\n", "new b.txt\n"]);
    expect(r.provider.requests).toHaveLength(2);
  });
});

describe("one result that settles it", () => {
  test("a file of ordinary length comes back whole in one read, and a longer one ends on a whole line with the place to go on", () => {
    const page = numbered(1_200);
    expect(page.length).toBeGreaterThan(30_000);
    expect(withinBudget("Read", page, 200_000)).toBe(page);
    const long = withinBudget("Read", numbered(5_000), 200_000), last = Number(/shown up to line (\d+): go on with offset (\d+)\]$/.exec(long)![1]);
    expect(long.length).toBeLessThanOrEqual(READ_MOST + 100);
    expect(long).toContain(`${last}\tline ${last} of the page\n[shown up to line ${last}: go on with offset ${last + 1}]`);
    expect(long).not.toContain("omitted");
  });

  test("a small window still gets a small piece", () => {
    expect(withinBudget("Read", numbered(5_000), 16_000).length).toBeLessThanOrEqual(8_200);
  });

  test("a change says that the file still reads, so no second step is needed to find out", () => {
    expect(syntaxOf("a.ts", "const a = 1;", "const a = 2;")).toEqual({ broke: false, said: "\nSyntax checked: fine." });
    expect(syntaxOf("a.json", "{}", '{"a":').broke).toBe(true);
    expect(syntaxOf("a.txt", "", "text").said).toBe("");
  });

  test("the scripts inside a page are read too, with the line in the page", () => {
    const page = (code: string): string => `<html>\n<body>\n<script>\n${code}\n</script>\n<script type="application/json">{not js}</script>\n<script src="a.js"></script>\n</body></html>`;
    expect(syntaxOf("index.html", undefined, page("const a = 1;")).said).toContain("fine");
    const broken = syntaxOf("index.html", page("const a = 1;"), page("const a = ;"));
    expect(broken.broke).toBe(true);
    expect(broken.said).toContain("line 4");
    expect(syntaxOf("index.html", undefined, "<p>no script</p>").said).toBe("");
  });
});

test("every kind of model is told to send what it already knows together", async () => {
  for (const small of [true, false]) {
    const r = rig(() => ({ text: "ok" }), { cwd: tmp(), ...(small ? { small: true } : {}) });
    await r.turn(prompt("hi", { qid: "q" }));
    expect(r.provider.requests[0]!.system).toMatch(small ? /Send calls together/ : /Take big steps/);
  }
});
