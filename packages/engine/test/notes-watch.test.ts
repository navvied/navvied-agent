import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MOST_NOTES_WATCHED, NotesWatch, holdNotes, onNotesTouched, watchNotes } from "../src/notes-watch.ts";
import { until } from "./helpers.ts";

const SYSTEM_FILE_EVENTS_MS = 30_000;
const WAITING_TEST_MS = 2 * SYSTEM_FILE_EVENTS_MS;
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const fileIn = (name: string): string => { const dir = mkdtempSync(join(tmpdir(), "navvied-watch-")); dirs.push(dir); mkdirSync(dir, { recursive: true }); const file = join(dir, name); writeFileSync(file, "# What navvied remembers\n"); return file; };

describe("one watcher per open notes file", () => {
  test("a change to a held file is told with its path, also when the file is replaced whole, and not for a file beside it", async () => {
    const told: string[] = [], file = fileIn("memory.md");
    const w = new NotesWatch(4, (f) => told.push(f));
    w.hold([file]);
    await until(() => { if (!told.length) writeFileSync(file, "# Not heard yet\n"); return told.length > 0; }, SYSTEM_FILE_EVENTS_MS);
    told.length = 0;
    writeFileSync(join(file, "..", "memory.use.json"), "{}");
    writeFileSync(`${file}.tmp`, "## A\n");
    rmSync(file);
    writeFileSync(file, "## A\n");
    await until(() => told.length > 0, SYSTEM_FILE_EVENTS_MS);
    expect(new Set(told)).toEqual(new Set([file]));
    w.close();
  }, WAITING_TEST_MS);

  test("at most the given number of files are watched: holding one more lets the oldest go", async () => {
    const told: string[] = [], first = fileIn("memory.md"), second = fileIn("memory.md");
    const w = new NotesWatch(1, (f) => told.push(f));
    w.hold([first]);
    w.hold([second]);
    expect(w.watched()).toEqual([second]);
    writeFileSync(first, "## Changed\n");
    await until(() => { if (!told.includes(second)) writeFileSync(second, "## Changed\n"); return told.includes(second); }, SYSTEM_FILE_EVENTS_MS);
    expect(told.includes(first)).toBe(false);
    w.close();
    expect(w.watched()).toEqual([]);
  }, WAITING_TEST_MS);

  test("holding a file again does not open a second watcher", () => {
    const file = fileIn("memory.md"), w = new NotesWatch(4, () => undefined);
    w.hold([file, file]);
    w.hold([file]);
    expect(w.watched()).toEqual([file]);
    w.close();
  });

  test("a file held for good, as the proof checks and the account sync hold theirs, is still heard after many other files pushed the rest out, and pushing out is no warning", async () => {
    const warnings: string[] = [], hear = (w: Error): void => { warnings.push(w.message); };
    process.on("warning", hear);
    const mine = fileIn("memory.md"), heard: string[] = [];
    const release = holdNotes([mine]), stop = onNotesTouched((files) => { heard.push(...files); });
    watchNotes(Array.from({ length: MOST_NOTES_WATCHED + 20 }, () => fileIn("memory.md")));
    let edits = 0;
    await until(() => { if (!heard.includes(mine)) writeFileSync(mine, `## Edited by hand ${++edits}\n`); return heard.includes(mine); }, SYSTEM_FILE_EVENTS_MS);
    stop();
    release();
    process.off("warning", hear);
    expect(warnings.filter((w) => w.includes("more notes files"))).toEqual([]);
  }, WAITING_TEST_MS);
});
