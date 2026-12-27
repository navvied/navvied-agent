import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkStart } from "../src/declared-checks.ts";
import { END_CHECKS_MS, PassedChecks } from "../src/passed-checks.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
afterAll(hook("passed-checks removes what it made", async () => { await removeTrees(dirs); }), HOOK_MS);
const project = (scripts: Record<string, string>): string => { const d = mkdtempSync(join(tmpdir(), "navvied-passed-")); dirs.push(d); writeFileSync(join(d, "package.json"), JSON.stringify({ scripts })); return d; };

const turn = (root: string, commands: readonly string[]) => {
  const start = checkStart(root), checks = new PassedChecks();
  checks.noteCall("Write", { file_path: join(root, "a.ts"), content: "x" }, start);
  for (const command of commands) checks.noteCall("Bash", { command }, start);
  return { start, checks };
};

test("only a check that was run counts, never one that is only named in a command", async () => {
  const root = project({ test: "sh check.sh" });
  for (const command of ["echo bun run test", "echo 'run bun run test later'", "grep 'bun run test' README.md", "cat package.json # bun run test"]) {
    const { start, checks } = turn(root, [command]), ran: string[] = [];
    expect([command, await checks.atTheEnd(start, () => false, async (check) => { ran.push(check); return true; })]).toEqual([command, undefined]);
    expect(ran).toEqual([]);
  }
  const { start, checks } = turn(root, ["cd . && bun run test"]), ran: string[] = [];
  expect(await checks.atTheEnd(start, () => false, async (check) => { ran.push(check); return true; })).toBe("bun run test");
  expect(ran).toEqual(["bun run test"]);
});

test("checks that run the same script run once, and all of them together get one time budget", async () => {
  const root = project({ test: "sh check.sh", lint: "sh lint.sh", build: "sh build.sh" });
  const { start, checks } = turn(root, ["npm test", "npm run test", "bun run test", "npm run lint", "npm run build"]);
  let clock = 0;
  const budgets: [string, number][] = [];
  const proof = await checks.atTheEnd(start, () => false, async (check, budget) => { budgets.push([check, budget]); clock += check === "npm run lint" ? END_CHECKS_MS - 1_000 : 500; return true; }, () => clock);
  expect(budgets.map(([c]) => c)).toEqual(["npm test", "npm run lint", "npm run build"]);
  expect(budgets.map(([, b]) => b)).toEqual([END_CHECKS_MS, END_CHECKS_MS - 500, 500]);
  expect(proof).toBe("npm test");
  const { start: s2, checks: c2 } = turn(root, ["npm run lint", "npm run build"]);
  let late = 0;
  const later: string[] = [];
  await c2.atTheEnd(s2, () => false, async (check) => { later.push(check); late += END_CHECKS_MS; return true; }, () => late);
  expect(later).toEqual(["npm run lint"]);
});
