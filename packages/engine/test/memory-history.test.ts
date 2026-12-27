import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HISTORY_FILE, HISTORY_MOST, applyShared, goneLost, keep, lastChange, lostVersions, noteItems, recordHash, restoreLost, sharedRecords, undoChange, type MemoryPaths } from "../src/index.ts";
import type { MemoryRecord } from "../src/memory-records.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), "navvied-memory-history-")); dirs.push(d); return d; };
afterAll(hook("memory history removes what it made", async () => { await removeTrees(dirs); }), HOOK_MS);
const TODAY = { today: "2026-12-24", origin: "user" as const };

function place(): { paths: MemoryPaths; file: string; base: Map<string, string>; record: MemoryRecord } {
  const home = temp(), file = join(home, "memory.md");
  const paths = { user: file, project: join(home, "p", ".navvied", "memory.md") };
  keep(paths, { action: "add", scope: "user", text: "Answer in English." }, TODAY);
  const record = sharedRecords(file)[0]!;
  return { paths, file, base: new Map([[record.id, recordHash(record)]]), record };
}
const synced = (base: Map<string, string>) => (id: string): string | undefined => base.get(id);
const bodies = (paths: MemoryPaths): string[] => noteItems(paths, "user").map((n) => n.body);

describe("a conflict keeps the losing version in the one history, with its record id", () => {
  test("a change made here that loses to a change from elsewhere is kept as changed", () => {
    const p = place();
    keep(p.paths, { action: "replace", scope: "user", target: p.record.id, text: "Answer in German." }, TODAY);
    applyShared(p.file, [{ ...p.record, body: "Answer in Indonesian.", title: "Answer in Indonesian." }], [], synced(p.base));
    expect(bodies(p.paths)).toEqual(["Answer in Indonesian."]);
    expect(lostVersions(p.file).map((l) => ({ id: l.id, how: l.how, body: l.record.body }))).toEqual([{ id: p.record.id, how: "changed", body: "Answer in German." }]);
    expect(noteItems(p.paths, "user")[0]!.history?.filter((v) => v.lost).map((v) => ({ lost: v.lost, body: v.body }))).toEqual([{ lost: "changed", body: "Answer in German." }]);
    expect(goneLost(p.paths)).toEqual([]);
  });

  test("a change made here that loses to a forget from elsewhere is kept as forgotten", () => {
    const p = place();
    keep(p.paths, { action: "replace", scope: "user", target: p.record.id, text: "Answer in German." }, TODAY);
    applyShared(p.file, [], [p.record.id], synced(p.base));
    expect(bodies(p.paths)).toEqual([]);
    expect(lostVersions(p.file).map((l) => ({ id: l.id, how: l.how, body: l.record.body }))).toEqual([{ id: p.record.id, how: "forgotten", body: "Answer in German." }]);
    expect(goneLost(p.paths).map((l) => ({ id: l.id, lost: l.lost, body: l.body }))).toEqual([{ id: p.record.id, lost: "forgotten", body: "Answer in German." }]);
  });

  test("a forget made here that loses to a change from elsewhere is kept, and the change comes in", () => {
    const p = place();
    keep(p.paths, { action: "forget", scope: "user", target: p.record.id }, TODAY);
    applyShared(p.file, [{ ...p.record, body: "Answer in Indonesian." }], [], synced(p.base));
    expect(bodies(p.paths)).toEqual(["Answer in Indonesian."]);
    expect(lostVersions(p.file).map((l) => ({ id: l.id, how: l.how, body: l.record.body }))).toEqual([{ id: p.record.id, how: "kept", body: "Answer in Indonesian." }]);
    expect(noteItems(p.paths, "user")[0]!.history?.map((v) => v.lost)).toContain("kept");
  });

  test("nothing is kept when this side did not change the record, or both sides wrote the same text", () => {
    const p = place();
    applyShared(p.file, [{ ...p.record, body: "Answer in Indonesian." }], [], synced(p.base));
    const now = sharedRecords(p.file)[0]!;
    keep(p.paths, { action: "replace", scope: "user", target: p.record.id, text: "Answer in Dutch." }, TODAY);
    applyShared(p.file, [sharedRecords(p.file)[0]!], [], synced(new Map([[p.record.id, recordHash(now)]])));
    applyShared(p.file, [], [], synced(p.base));
    expect(lostVersions(p.file)).toEqual([]);
  });

  test("the history keeps the newest versions only, and reads an older history without the conflict line", () => {
    const p = place();
    writeFileSync(join(p.file, "..", HISTORY_FILE), `## Old version\n- kind: note\n- id: ${p.record.id}\n\nAnswer in French.\n\n`);
    expect(lostVersions(p.file).map((l) => ({ id: l.id, at: l.at, how: l.how, body: l.record.body }))).toEqual([{ id: p.record.id, at: 0, how: "changed", body: "Answer in French." }]);
    const later = Array.from({ length: HISTORY_MOST - 1 }, (_, i) => `## Kept ${i}\n- lost: ${Date.now() + 60_000 + i}, changed\n- id: ${p.record.id}\n\nKept ${i}.\n\n`).join("");
    writeFileSync(join(p.file, "..", HISTORY_FILE), `${readFileSync(join(p.file, "..", HISTORY_FILE), "utf8")}${later}`);
    keep(p.paths, { action: "replace", scope: "user", target: p.record.id, text: "Answer in German." }, TODAY);
    applyShared(p.file, [{ ...p.record, body: "Theirs." }], [], synced(p.base));
    const all = lostVersions(p.file);
    expect(all).toHaveLength(HISTORY_MOST);
    expect(all.at(-1)!.record.body).toBe("Answer in German.");
    expect(all.at(-1)!.at).toBeGreaterThan(all.at(-2)!.at);
    expect(readFileSync(join(p.file, "..", HISTORY_FILE), "utf8")).not.toContain("Answer in French.");
  });
});

describe("a lost version is brought back through the same undo", () => {
  test("a lost change comes back over the winner, and Undo puts the winner back", () => {
    const p = place();
    keep(p.paths, { action: "replace", scope: "user", target: p.record.id, text: "Answer in German." }, TODAY);
    applyShared(p.file, [{ ...p.record, body: "Answer in Indonesian." }], [], synced(p.base));
    const [lost] = lostVersions(p.file);
    expect(restoreLost(p.paths, lost!.id, lost!.at)).toBe(`Brought back: ${lost!.record.title}`);
    expect(bodies(p.paths)).toEqual(["Answer in German."]);
    expect(lastChange(p.paths)).toMatchObject({ id: p.record.id, title: lost!.record.title });
    expect(undoChange(p.paths).said).toBe(`Undone: ${lost!.record.title}`);
    expect(bodies(p.paths)).toEqual(["Answer in Indonesian."]);
  });

  test("a change forgotten elsewhere comes back as a record again", () => {
    const p = place();
    keep(p.paths, { action: "replace", scope: "user", target: p.record.id, text: "Answer in German." }, TODAY);
    applyShared(p.file, [], [p.record.id], synced(p.base));
    const [lost] = lostVersions(p.file);
    restoreLost(p.paths, lost!.id, lost!.at);
    expect(bodies(p.paths)).toEqual(["Answer in German."]);
  });

  test("a forget that lost is made again", () => {
    const p = place();
    keep(p.paths, { action: "forget", scope: "user", target: p.record.id }, TODAY);
    applyShared(p.file, [{ ...p.record, body: "Answer in Indonesian." }], [], synced(p.base));
    const [lost] = lostVersions(p.file);
    expect(restoreLost(p.paths, lost!.id, lost!.at)).toBe(`Forgotten: ${lost!.record.title}`);
    expect(bodies(p.paths)).toEqual([]);
  });

  test("a version that is not in the history is refused", () => {
    const p = place();
    expect(restoreLost(p.paths, p.record.id, 1)).toStartWith("Error:");
    expect(bodies(p.paths)).toEqual(["Answer in English."]);
  });
});
