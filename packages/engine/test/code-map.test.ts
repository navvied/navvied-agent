import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CodeSense } from "../src/code/index.ts";
import { DEFAULT_SETTING, Sandbox } from "../src/sandbox/index.ts";
import { grep } from "../src/tools/index.ts";
import type { ToolContext } from "../src/types.ts";

const dirs: string[] = [], opened: CodeSense[] = [];
afterAll(() => { for (const c of opened) c.close(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function project(files: Record<string, string>) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "navvied-map-")));
  dirs.push(cwd);
  for (const [name, text] of Object.entries(files)) { mkdirSync(dirname(join(cwd, name)), { recursive: true }); writeFileSync(join(cwd, name), text); }
  const code = new CodeSense({ cwd, sandbox: new Sandbox({ setting: () => DEFAULT_SETTING }) });
  opened.push(code);
  const ctx = { cwd, code, signal: new AbortController().signal, emit() {} } as unknown as ToolContext;
  return { ask: async (args: Record<string, unknown>) => String(await grep.run(args, ctx)) };
}

const SHOP = {
  "shop/tax.lua": "function rate()\n  return 0.1\nend\n",
  "shop/price.lua": "local tax = require('shop.tax')\n\nfunction total(items)\n  local sum = #items\n  return sum * (1 + rate())\nend\n",
  "page.lua": "local price = require('shop.price')\n\nfunction show(items)\n  if items then\n    print(total(items))\n  end\nend\n",
  "main.lua": "local page = require('page')\n\nfunction start()\n  show({1, 2})\nend\n",
};

describe("who calls whom", () => {
  test("each use says which function it is in, then who reaches those, then what it calls itself", async () => {
    const said = await project(SHOP).ask({ pattern: "total", output_mode: "symbol" });
    expect(said).toBe("function total, defined at shop/price.lua:3, used in 1 place:\npage.lua:5 in show: print(total(items))\nReached from: start (main.lua:3) through show\nCalls: rate (shop/tax.lua:1)");
  });

  test("a caller whose name several files define is not followed: its uses may mean another", async () => {
    const said = await project({ ...SHOP, "other.lua": "function show()\n  return 1\nend\n" }).ask({ pattern: "total", output_mode: "symbol" });
    expect(said).toContain("page.lua:5 in show");
    expect(said).not.toContain("Reached from");
  });

  test("a method of a script is found as the place a use is in", async () => {
    const said = await project({ "a.js": "export function total(x) {\n  return x;\n}\n", "b.js": "import { total } from './a.js';\n\nclass Cart {\n  async pay(items) {\n    if (items) {\n      return total(items);\n    }\n  }\n}\n" }).ask({ pattern: "total", output_mode: "symbol" });
    expect(said).toContain("b.js:6 in pay: return total(items);");
  });
});

describe("code as it is really written", () => {
  test("without indentation the braces tell where a function ends, and a body on one line counts", async () => {
    const said = await project({ "a.js": "const go = () => {\nreturn work(1);\n}\nfunction work(n) {\nreturn n;\n}\nfunction one() { return work(2); }\nwork(3);\n" }).ask({ pattern: "work", output_mode: "symbol" });
    expect(said.split("\n").slice(1, 4)).toEqual(["a.js:2 in go: return work(1);", "a.js:7 in one: function one() { return work(2); }", "a.js:8: work(3);"]);
  });
  test("a brace in a text or a comment closes nothing", async () => {
    const said = await project({ "a.js": "function go() {\n  const s = \"}\"; // }\n  return work(s);\n}\nfunction work(n) {\n  return n;\n}\n" }).ask({ pattern: "work", output_mode: "symbol" });
    expect(said).toContain("a.js:3 in go");
  });
  test("a value that is no function is not the place a use is in", async () => {
    const said = await project({ "a.py": "def work():\n    return 1\n\ndef go():\n    total = work()\n    return total\n" }).ask({ pattern: "work", output_mode: "symbol" });
    expect(said).toContain("a.py:5 in go");
  });
});

describe("the map of a folder", () => {
  test("what a class holds is in it, in each language's way of writing one", async () => {
    const said = await project({
      "Shop.java": "public class Shop {\n  public int total(int a) {\n    return a;\n  }\n  void pay() {\n    total(3);\n  }\n}\n",
      "x.rs": "pub struct Cart;\n\nimpl Cart {\n    pub fn add(&self) {}\n}\n",
      "c.py": "class Till:\n    def open(self):\n        def inner():\n            pass\n        return inner\n",
      "t.ts": "export class Desk {\n  async sell(x: number): Promise<void> {\n    if (x) {\n      return;\n    }\n  }\n}\n",
    }).ask({ pattern: "", output_mode: "symbol" });
    expect(said.split("\n").slice(1)).toEqual(["c.py (5 lines): Till, open", "Shop.java (8 lines): Shop, total, pay", "t.ts (7 lines): Desk, sell", "x.rs (5 lines): Cart, add"]);
  });

  test("every file with its length and its names, the ones others rely on first", async () => {
    const said = await project({ ...SHOP, "shop/price.lua": `function unused()\n  return 1\nend\n\n${SHOP["shop/price.lua"]}` }).ask({ pattern: ".", output_mode: "symbol" });
    expect(said).toBe("4 code files, 25 lines. The names other files use most come first.\nmain.lua (5 lines): start\npage.lua (7 lines): show\nshop/price.lua (10 lines): total, unused\nshop/tax.lua (3 lines): rate");
  });

  test("a large one is told folder by folder, and says how to go on", async () => {
    const files = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`part${i % 4}/m${i}.lua`, `function made${i}()\n  return ${i}\nend\n`]));
    const said = await project({ ...files, "use.lua": "local m5 = require('part1.m5')\nmade5()\n" }).ask({ pattern: ".", output_mode: "symbol" });
    expect(said.split("\n")).toHaveLength(7);
    expect(said).toContain("part1/ (20 files, 60 lines): made5 in m5.lua");
    expect(said).toContain("give one of these folders as path for its files");
  });

  test("a folder with no code in it is searched as text", async () => {
    expect(await project({ "a.txt": "hello\n" }).ask({ pattern: ".", output_mode: "symbol" })).toContain("a.txt:1:hello");
  });
});

describe("the search without ripgrep", () => {
  const path = process.env.PATH;
  const alone = async (files: Record<string, string>, args: Record<string, unknown>): Promise<string> => { process.env.PATH = "/nowhere"; try { return await project(files).ask(args); } finally { process.env.PATH = path; } };

  test("a look past the end of the line sees the line only", async () => {
    expect(await alone({ "a.txt": "foo\nbar\n" }, { pattern: "foo(?!\\s)" })).toContain("a.txt:1:foo");
  });

  test("the exact way wins over the looser ones wherever its files come", async () => {
    const said = await alone({ "a.txt": "TOTAL\n", "b.txt": "total\n" }, { pattern: "total" });
    expect(said).toContain("b.txt:1:total");
    expect(said).not.toContain("TOTAL");
  });

  test("a pattern that is no pattern is looked for as plain text, and named as wrong only when nothing holds it", async () => {
    expect(await alone({ "a.txt": "call(a\n" }, { pattern: "call(a" })).toContain("a.txt:1:call(a");
    expect(await alone({ "a.txt": "x\n" }, { pattern: "call(a" })).toContain("not a valid regular expression");
  });
});
