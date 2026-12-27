import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NOTES_LIMITS_MS, TREE_SAMPLED, hubTimes, limitsTable, notesTimes, openHub, sampleTree, seedNotes, treeOf, withinLimits } from "../src/light.ts";
import { API_P95_TARGET_MS, slopePerHour, timed, timesTable } from "../src/light-time.ts";
import { startMock } from "../src/mock.ts";
import { CLI } from "../src/world.ts";
import { HOOK_MS, hook, removeTree } from "../../protocol/test/support/cleanup.ts";

const dir = mkdtempSync(join(tmpdir(), "navvied-eval-light-test-"));
afterAll(hook("the light measure removes what it made", async () => { await removeTree(dir); }), HOOK_MS);
const SMALL_SEED = 200;
const alive = (pid: number): boolean => existsSync(`/proc/${pid}`);

describe("numbers of the light measure", () => {
  test("the slope is the growth per hour of a straight line through the samples, and flat samples have none", () => {
    expect(slopePerHour([{ hours: 0, value: 100 }, { hours: 1, value: 110 }, { hours: 2, value: 120 }])).toBeCloseTo(10);
    expect(slopePerHour([{ hours: 0, value: 50 }, { hours: 3, value: 50 }])).toBe(0);
    expect(slopePerHour([{ hours: 1, value: 7 }])).toBe(0);
  });

  test("a path is timed after one warm-up call, and the table marks a p95 over the target", async () => {
    let calls = 0;
    const times = await timed("counted", 20, async () => { calls += 1; });
    expect(calls).toBe(21);
    expect(times.rounds).toBe(20);
    expect(times.p95).toBeGreaterThanOrEqual(times.p50);
    const table = timesTable([{ path: "slow", rounds: 1, p50: 1, p95: API_P95_TARGET_MS + 1, slowest: 300 }, { path: "quick", rounds: 1, p50: 1, p95: 2, slowest: 3 }]);
    expect(table).toContain("| slow | 1 | 1.0 ms | 201.0 ms | 300.0 ms | NO |");
    expect(table).toContain("| quick | 1 | 1.0 ms | 2.0 ms | 3.0 ms | yes |");
  });

  test("the notes check fails past its limits: a first page or search over 150 ms, an outside edit told over 150 ms, a save at 10,000 notes over 100 ms", () => {
    const row = (path: string, p95: number, limit: number) => ({ path, rounds: 1, p50: 1, p95, slowest: p95, limit });
    expect(NOTES_LIMITS_MS).toEqual({ list: 150, outside: 150, save: 100 });
    expect(withinLimits([row("page", 149, 150), row("save", 100, 100)])).toBe(true);
    expect(withinLimits([row("page", 151, 150)])).toBe(false);
    expect(withinLimits([row("save", 100.5, 100)])).toBe(false);
    expect(limitsTable([row("save", 120, 100)])).toContain("| save | 1 | 1.0 ms | 120.0 ms | 120.0 ms | 100 ms | NO |");
  });

  test.skipIf(!TREE_SAMPLED)("a sample counts every process of the tree, its memory and its open files", async () => {
    const child = Bun.spawn(["sh", "-c", "sleep 60 & echo started; wait"], { stdout: "pipe", stderr: "ignore" });
    try {
      await child.stdout.getReader().read();
      expect(treeOf(child.pid).length).toBeGreaterThanOrEqual(2);
      const s = sampleTree(child.pid);
      expect(s.processes).toBe(treeOf(child.pid).length);
      expect(s.rssKb).toBeGreaterThan(0);
      expect(s.pssKb).toBeGreaterThan(0);
      expect(s.fds).toBeGreaterThan(0);
    } finally { for (const pid of treeOf(child.pid).reverse()) process.kill(pid, "SIGKILL"); await child.exited; }
    expect(sampleTree(child.pid)).toEqual({ rssKb: 0, pssKb: 0, cpuMs: 0, fds: 0, processes: 0 });
  });
});

describe("the hub is measured on what it holds", () => {
  test("the hub is seeded with conversations and notes, every path is timed, and closing it ends the engine", async () => {
    const model = startMock([], "lazy");
    const hub = await openHub([process.execPath, CLI], model, join(dir, "hub"));
    try {
      const rows = await hubTimes(hub, 2);
      expect(rows.map((r) => r.path)).toEqual(["hub GET /api/info", "hub ws sessions", "hub ws memory.list", "hub ws schedules", "hub ws tools", "hub ws prompt, until taken", "hub ws prompt, until done (mock model)"]);
      expect(rows.every((r) => r.rounds === 2 && r.p95 > 0)).toBe(true);
      expect(model.requests.length).toBeGreaterThanOrEqual(32);
    } finally { await hub.close(); model.stop(); }
    expect(alive(hub.pid)).toBe(false);
  }, 120_000);

  test("the notes check runs every path end to end on a small seed: the first page, a search, an outside edit until it is told, and saves until they are answered", async () => {
    const model = startMock([], "lazy"), root = join(dir, "notes");
    const paths = seedNotes(root, SMALL_SEED);
    const hub = await openHub([process.execPath, CLI], model, root);
    try {
      const rows = await notesTimes(hub, paths, SMALL_SEED, 1);
      expect(rows.map((r) => [r.path, r.limit, r.rounds])).toEqual([[`notes first page (${SMALL_SEED})`, 150, 1], [`notes search (${SMALL_SEED})`, 150, 1], [`notes outside edit, told (${SMALL_SEED})`, 150, 1], [`notes save to user, told (${SMALL_SEED})`, 100, 1], [`notes save to project, told (${SMALL_SEED})`, 100, 1]]);
    } finally { await hub.close(); model.stop(); }
  }, 120_000);
});
