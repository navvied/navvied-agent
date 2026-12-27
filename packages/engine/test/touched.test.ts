import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { touchedPaths } from "../src/index.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
afterAll(hook("touched removes what it made", async () => { await removeTrees(dirs); }), HOOK_MS);

const project = (): { cwd: string; home: string } => {
  const home = mkdtempSync(join(tmpdir(), "navvied-touched-home-")), cwd = mkdtempSync(join(tmpdir(), "navvied-touched-"));
  dirs.push(home, cwd);
  mkdirSync(join(cwd, ".git"));
  return { cwd, home };
};

test("the files a shell command reads count as touched: the pattern is never a path, flags that take a value take it, cd is followed, and nothing outside the project counts", () => {
  const where = project(), read = (command: string): string[] => touchedPaths("Bash", { command }, where), at = (...p: string[]): string => join(where.cwd, ...p);
  expect(read("grep -rn handler src")).toEqual([at("src")]);
  expect(read("grep -e 42 notes.txt")).toEqual([at("notes.txt")]);
  expect(read("grep -A 3 -m 2 error logs/app.log")).toEqual([at("logs", "app.log")]);
  expect(read("rg -t ts handler lib")).toEqual([at("lib")]);
  expect(read("rg --type ts -g '*.ts' handler")).toEqual([]);
  expect(read("sed -n '1,20p' a.ts")).toEqual([at("a.ts")]);
  expect(read("sed -e s/a/b/ b.ts")).toEqual([at("b.ts")]);
  expect(read("awk -F, '{print $1}' data.csv")).toEqual([at("data.csv")]);
  expect(read("awk -F , '{print $2}' data.csv")).toEqual([at("data.csv")]);
  expect(read("awk -f prog.awk data.csv")).toEqual([at("prog.awk"), at("data.csv")]);
  expect(read("head -n 5 < docs/b.md")).toEqual([at("docs", "b.md")]);
  expect(read("cd pkg && cat a.ts && cd .. && cat b.ts")).toEqual([at("pkg", "a.ts"), at("b.ts")]);
  expect(read("cat ~/.ssh/config ../other/x /etc/passwd")).toEqual([]);
  expect(read("cd ~ && cat notes.md")).toEqual([]);
  expect(touchedPaths("Bash", { command: "cat a.ts" })).toEqual([]);
});
