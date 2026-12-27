import { afterAll, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { applyShared, keep, keepRecord, noteItems, undoChange, notesTouched, onNotesChanged, placeVersions, sharedRecords, type NotesChange } from "@navvied/engine";
import { removeWhole } from "../../engine/src/state-file.ts";
import { PASSED_AS, staleByCommand } from "../../engine/src/memory.ts";
import { writeAtomic } from "../../engine/src/tools/text-file.ts";
import { chmodSync, statSync, symlinkSync } from "node:fs";
import { MEMORY_PAGE, heldChange, heldPage, memoryAsk, noteKey, type EngineEvent, type MemoryHeld, type MemoryScope, type MemoryView } from "@navvied/protocol";
import { addNote, changeNote, laneChange, memoryPage, retireNote, undoNote, type MemoryAt } from "../src/page-memory.ts";
import { memoryPathsFor } from "../src/memory-ui.ts";
import { remove, tempDir } from "./helpers.ts";
import { KEEPS_MODE_BITS } from "../../protocol/test/support/platform.ts";

const dirs: string[] = [];
afterAll(() => { dirs.forEach(remove); });
const TODAY = "2026-12-26";
const NOTES = 10_000;
const CHANGE_ROUNDS = 10;
const WRITES_TAKE_MS = 60_000;
const PAGE_BYTES_MOST = 64 * 1024;
const PLACES: readonly MemoryScope[] = ["user", "computer", "project", "local"];

type Changed = Extract<EngineEvent, { ev: "memory.changed" }>;
const record = (i: number, body = `The project keeps release notes for part number ${i}.`): string => `## Release notes for part ${i}\n- kind: note\n- tags: part${i % 40}\n- author: the person, ${TODAY}\n- status: active\n- id: ${i.toString(36).padStart(6, "0")}\n\n${body}\n`;

function seeded(count: number): MemoryAt {
  const home = tempDir(), cwd = tempDir(), folder = join(home, "config");
  dirs.push(home, cwd);
  const paths = memoryPathsFor(cwd, folder);
  for (const [at, scope] of PLACES.entries()) {
    const file = paths[scope as "user" | "computer" | "project" | "local"]!;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `# What navvied remembers\n\n${Array.from({ length: count / PLACES.length }, (_, i) => record(at * count + i)).join("\n")}`);
  }
  return { paths, cwd, folder };
}

const first = (at: MemoryAt, view: MemoryView): MemoryHeld => heldPage(undefined, memoryPage(at, memoryAsk(view)), view) as MemoryHeld;
const keys = (h: MemoryHeld): string[] => h.items.map(noteKey);
const heardDuring = async (write: () => unknown): Promise<NotesChange[]> => {
  const got: NotesChange[] = [], stop = onNotesChanged((change) => { got.push(change); });
  try { write(); await Promise.resolve(); } finally { stop(); }
  return got;
};
const told = async (at: MemoryAt, write: () => unknown): Promise<Changed[]> => (await heardDuring(write)).flatMap((c) => laneChange(at, c) ?? []);
const SAVE_ROUNDS = 10;
const UNDO_FILE_MOST = 64 * 1024;

describe("the notes of 10,000 notes", () => {
  const at = seeded(NOTES);
  memoryPage(at);

  test("the first page holds one page, counts every note and stays small", () => {
    const page = memoryPage(at);
    expect(page.items).toHaveLength(MEMORY_PAGE);
    expect(page.more).toBe(true);
    expect(Object.values(page.counts).reduce((a, b) => a + (b ?? 0), 0)).toBe(NOTES);
    expect(JSON.stringify(page).length).toBeLessThan(PAGE_BYTES_MOST);
  });

  test("a search and a place are answered on the engine", () => {
    expect(memoryPage(at, { find: "part number 12077" }).items.map((n) => n.body)).toEqual(["The project keeps release notes for part number 12077."]);
    expect(memoryPage(at, { scope: "local" }).items.every((n) => n.scope === "local")).toBe(true);
  });

  test("every write is told once per place, after the whole change is on disk, and the screen equals a fresh load after add, edit, forget, retire and undo", async () => {
    for (const view of [{}, { scope: "user" as const }]) {
      let held = first(at, view);
      const check = async (write: () => unknown): Promise<void> => {
        const changes = await told(at, write);
        expect(changes.length).toBeGreaterThan(0);
        expect(new Set(changes.map((c) => c.place)).size).toBe(changes.length);
        for (const change of changes) {
          expect(change.reset).toBeUndefined();
          expect(change.put.length + change.gone.length).toBeLessThanOrEqual(2);
          expect(JSON.stringify(change).length).toBeLessThan(PAGE_BYTES_MOST);
          const merged = heldChange(held, change);
          if (merged === "ask") throw new Error("a change in order asked for the first page again");
          held = merged;
        }
        expect(keys(held)).toEqual(keys(first(at, view)).slice(0, held.items.length));
        expect(held.items).toEqual(first(at, view).items.slice(0, held.items.length));
      };
      await check(() => addNote(at, "user", `The person reads Indonesian ${JSON.stringify(view)}`, TODAY));
      const top = held.items[0]!;
      await check(() => changeNote(at, { id: top.id, scope: top.scope, text: "The project keeps release notes in the docs folder." }, TODAY));
      await check(() => retireNote(at, held.items[1]!.id, held.items[1]!.scope, TODAY));
      await check(() => undoNote(at));
      await check(() => changeNote(at, { id: held.items[2]!.id, scope: held.items[2]!.scope }, TODAY));
    }
  }, WRITES_TAKE_MS);

  test("each outside edit of one record is told as that change, updating the index in place", async () => {
    const file = at.paths.computer!;
    for (let i = 0; i < CHANGE_ROUNDS; i++) {
      appendFileSync(file, `\n${record(90_000 + i, `Round ${i} keeps a note`)}`);
      const changes = await told(at, () => notesTouched(file));
      expect(changes.flatMap((c) => c.put.map((p) => p.note.body)).filter((b) => b.startsWith("Round"))).toEqual([`Round ${i} keeps a note`]);
    }
  }, WRITES_TAKE_MS);

  test("a hand edit of one record in the middle of a file is that one change, and the rest stay the same objects", async () => {
    const file = at.paths.computer!, before = noteItems(at.paths, "computer"), target = before[1200]!;
    writeFileSync(file, readFileSync(file, "utf8").replace(`part number ${target.body.match(/\d+/)![0]}.`, "part number changed by hand."));
    const changes = await told(at, () => notesTouched(file)), after = noteItems(at.paths, "computer");
    const seeds = (n: { body: string }): boolean => !n.body.startsWith("Round");
    expect(changes.flatMap((c) => c.put).filter((p) => seeds(p.note)).map((p) => [p.note.id, p.note.body])).toEqual([[target.id, "The project keeps release notes for part number changed by hand."]]);
    expect(after.filter((n, i) => n !== before[i] && seeds(n)).map((n) => n.id)).toEqual([target.id]);
  });

  for (const scope of ["user", "project"] as const) {
    test(`each save to ${scope} at 10,000 notes is announced to the open list with the new note`, async () => {
      for (let i = 0; i < SAVE_ROUNDS; i++) {
        const changes = await told(at, () => keep(at.paths, { action: "add", scope, text: `Save ${i} keeps a fact about ${scope} deploys` }, { today: TODAY, origin: "user" }));
        expect(changes.flatMap((c) => c.put.map((p) => p.note.body))).toContain(`Save ${i} keeps a fact about ${scope} deploys`);
      }
    }, WRITES_TAKE_MS);
  }

  test("undo is kept as the change each save made, not a copy of the whole file, and still brings the file back exactly", () => {
    const file = at.paths.user!, before = readFileSync(file, "utf8");
    keep(at.paths, { action: "add", scope: "user", text: "A fact to take back" }, { today: TODAY, origin: "user" });
    expect(statSync(file.replace(/\.md$/, ".undo.json")).size).toBeLessThan(UNDO_FILE_MOST);
    undoNote(at);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  test("the listing is not read again when nothing changed: the same note objects come back", () => {
    const [a] = noteItems(at.paths), [b] = noteItems(at.paths);
    expect(a).toBe(b!);
  });
});

describe("a write that tells no window itself", () => {
  test("is told to a window that holds the list, from the writer, before any other page is asked", async () => {
    const at = seeded(8);
    let held = first(at, {});
    const changes = await told(at, () => keep(at.paths, { action: "add", scope: "project", text: "Deploys go out on Fridays" }, { today: TODAY, origin: "self" }));
    for (const change of changes) held = heldChange(held, change) as MemoryHeld;
    expect(held.items.map((n) => n.body)).toContain("Deploys go out on Fridays");
    expect(first(at, {}).versions).toEqual(held.versions);
  });

  test("a sync from the account is told the same way", async () => {
    const at = seeded(8);
    let held = first(at, {});
    const [mine] = sharedRecords(at.paths.user!);
    const changes = await told(at, () => applyShared(at.paths.user!, [{ ...mine!, body: "Answer in Dutch", title: "Answer in Dutch" }], [], () => undefined));
    for (const change of changes) held = heldChange(held, change) as MemoryHeld;
    expect(held.items.find((n) => n.id === mine!.id)!.body).toBe("Answer in Dutch");
  });

  test("a window that missed a change asks for its first page again, and gets the versions it now holds", async () => {
    const at = seeded(8);
    const held = first(at, {});
    const missed = await told(at, () => keep(at.paths, { action: "add", scope: "user", text: "First write" }, { today: TODAY, origin: "user" }));
    const next = await told(at, () => keep(at.paths, { action: "add", scope: "user", text: "Second write" }, { today: TODAY, origin: "user" }));
    expect(missed.length).toBeGreaterThan(0);
    expect(heldChange(held, next.at(-1)!)).toBe("ask");
  });
});

describe("every way a notes file is written is heard by the one hook", () => {
  test("the Write and Edit tools' own file writes are told like any other write", async () => {
    const at = seeded(8);
    let held = first(at, {});
    const file = at.paths.project!;
    const changes = await told(at, () => writeAtomic(file, new TextEncoder().encode(`${readFileSync(file, "utf8")}\n${record(777, "Written by the Write tool")}`)));
    for (const change of changes) held = heldChange(held, change) as MemoryHeld;
    expect(held.items.map((n) => n.body)).toContain("Written by the Write tool");
  });

  test("a sync that brings nothing new writes nothing, so a sync that hears its own write comes to rest", async () => {
    const at = seeded(8), file = at.paths.user!, before = statSync(file, { bigint: true }).mtimeNs;
    const changes = await told(at, () => applyShared(file, [], [], () => undefined));
    expect(statSync(file, { bigint: true }).mtimeNs).toBe(before);
    expect(changes).toEqual([]);
  });

  test("a note the person keeps for the project is told as their own, with the ledger already written", async () => {
    const at = seeded(8);
    first(at, {});
    const changes = await told(at, () => keep(at.paths, { action: "add", scope: "project", text: "Builds run with make" }, { today: TODAY, origin: "user" }));
    const put = changes.flatMap((c) => c.put).find((p) => p.note.body === "Builds run with make")!;
    expect(put.note.inFiles).toBeUndefined();
  });
});

describe("a note keeps what it said before", () => {
  test("after a sync or a hand edit between changes, and in a new process, the history still has every earlier version", () => {
    const at = seeded(8), person = { today: TODAY, origin: "user" as const };
    const id = keepRecord(at.paths, { action: "add", scope: "user", text: "Deploys go out on Mondays" }, person).saved!.id;
    keep(at.paths, { action: "replace", scope: "user", target: id, text: "Deploys go out on Fridays" }, person);
    const [mine] = sharedRecords(at.paths.user!).filter((r) => r.id !== id);
    applyShared(at.paths.user!, [{ ...mine!, body: "Synced from another computer", title: "Synced from another computer" }], [], () => undefined);
    appendFileSync(at.paths.user!, `\n${record(91_000, "Written by hand")}`);
    keep(at.paths, { action: "replace", scope: "user", target: id, text: "Deploys go out on Sundays" }, person);
    const script = `const { noteItems } = await import(${JSON.stringify(join(import.meta.dir, "../../engine/src/index.ts"))}); const n = noteItems(${JSON.stringify(at.paths)}, "user").find((x) => x.id === ${JSON.stringify(id)}); console.log(JSON.stringify((n.history ?? []).map((v) => v.body)));`;
    const run = Bun.spawnSync([process.execPath, "-e", script], { cwd: at.cwd, stderr: "pipe" });
    expect(JSON.parse(run.stdout.toString())).toEqual(["Deploys go out on Fridays", "Deploys go out on Mondays"]);
  });
});

describe("the file tools keep what the person's files were", () => {
  test("a file written by the Write tool keeps its special rights, its temporary name is hidden, and a linked file under .navvied is written through", () => {
    const at = seeded(4), file = join(at.cwd, "run.sh"), outside = join(at.folder, "outside.md"), link = join(at.cwd, ".navvied", "linked.md");
    writeFileSync(file, "echo one\n");
    chmodSync(file, 0o4755);
    writeAtomic(file, new TextEncoder().encode("echo two\n"));
    if (KEEPS_MODE_BITS) expect(statSync(file).mode & 0o7777).toBe(0o4755);
    mkdirSync(dirname(outside), { recursive: true });
    writeFileSync(outside, "before\n");
    symlinkSync(outside, link);
    writeAtomic(link, new TextEncoder().encode("after\n"));
    expect(readFileSync(outside, "utf8")).toBe("after\n");
  });

  test("a file the patch tool deletes is told like a write", async () => {
    const at = seeded(8);
    let held = first(at, {});
    const changes = await told(at, () => removeWhole(at.paths.project!));
    for (const change of changes) { const merged = heldChange(held, change); held = merged === "ask" ? first(at, {}) : merged; }
    expect(held.items.some((n) => n.scope === "project")).toBe(false);
  });
});

describe("an edit or an undo that meets a changed file still does what was asked", () => {
  const person = { today: TODAY, origin: "user" as const };
  test("a note kept while the file is changed by hand is kept, and the hand change stays", () => {
    const at = seeded(8), file = at.paths.project!;
    let handEdited = false;
    const paths = { ...at.paths, trustedAt: (): boolean => { if (!handEdited) { handEdited = true; appendFileSync(file, `\n${record(92_000, "Added by hand meanwhile")}`); } return true; } };
    const said = keep(paths, { action: "add", scope: "project", text: "Release notes live in the docs folder" }, person);
    expect(handEdited).toBe(true);
    expect(said).toStartWith("Remembered");
    expect(readFileSync(file, "utf8")).toContain("Added by hand meanwhile");
    expect(noteItems(at.paths, "project").map((n) => n.body)).toContain("Release notes live in the docs folder");
  });

  test("a note is undone after an unrelated hand edit of the same file, and the hand edit stays", () => {
    const at = seeded(8), file = at.paths.user!;
    keep(at.paths, { action: "add", scope: "user", text: "A fact to take back" }, person);
    appendFileSync(file, `\n${record(93_000, "Kept by hand")}`);
    expect(undoChange(at.paths).undone?.title).toBe("A fact to take back");
    const bodies = noteItems(at.paths, "user").map((n) => n.body);
    expect(bodies).toContain("Kept by hand");
    expect(bodies).not.toContain("A fact to take back");
  });

  test("an earlier change is undone by its note even when a later change of another note came after it", () => {
    const at = seeded(8);
    const first = keepRecord(at.paths, { action: "add", scope: "user", text: "First fact" }, person).saved!;
    keep(at.paths, { action: "add", scope: "user", text: "Second fact" }, person);
    expect(undoChange(at.paths, first.id, first.at).undone?.title).toBe("First fact");
    const bodies = noteItems(at.paths, "user").map((n) => n.body);
    expect(bodies).toContain("Second fact");
    expect(bodies).not.toContain("First fact");
  });

  test("a later write that only marks a note keeps the earlier version in its history, also over an undo step of the old shape", () => {
    const at = seeded(8), evidence = `${PASSED_AS}bun test`;
    const id = keepRecord(at.paths, { action: "add", scope: "user", text: "Deploys go out on Mondays", evidence }, person).saved!.id;
    const before = readFileSync(at.paths.user!, "utf8");
    keep(at.paths, { action: "replace", scope: "user", target: id, text: "Deploys go out on Fridays", evidence }, person);
    const undo = at.paths.user!.replace(/\.md$/, ".undo.json"), steps = JSON.parse(readFileSync(undo, "utf8")) as Record<string, unknown>[];
    const { head: _h, tail: _t, record: _r, after: _a, ...old } = steps.at(-1)!;
    writeFileSync(undo, JSON.stringify([...steps.slice(0, -1), { ...old, was: before }]));
    staleByCommand(at.paths, "bun test");
    expect(noteItems(at.paths, "user").find((n) => n.id === id)!.history?.map((v) => v.body)).toContain("Deploys go out on Mondays");
  });

  test("a note undone out of order leaves the rest of the file as it was, to the last newline", () => {
    const at = seeded(8), file = at.paths.user!;
    const before = readFileSync(file, "utf8");
    keep(at.paths, { action: "add", scope: "user", text: "A fact added last" }, person);
    writeFileSync(file, `Written by hand at the top.\n${readFileSync(file, "utf8")}`);
    expect(undoChange(at.paths).undone?.title).toBe("A fact added last");
    expect(readFileSync(file, "utf8")).toBe(`Written by hand at the top.\n${before}`);
  });

  test("a save that finds the note already as asked writes nothing and adds no undo step", () => {
    const at = seeded(8), file = at.paths.project!, undo = file.replace(/\.md$/, ".undo.json"), random = Math.random;
    const rehearsal = seeded(8);
    Math.random = () => 0.5;
    try {
      keep(rehearsal.paths, { action: "add", scope: "project", text: "Builds run with make" }, person);
      const written = readFileSync(rehearsal.paths.project!, "utf8").slice(readFileSync(at.paths.project!, "utf8").length);
      const handText = `${readFileSync(file, "utf8")}${written}`;
      const stepsBefore = existsSync(undo) ? readFileSync(undo, "utf8") : "";
      let handIno: bigint | undefined;
      const paths = { ...at.paths, trustedAt: (): boolean => { if (handIno === undefined) { writeFileSync(file, handText); handIno = statSync(file, { bigint: true }).ino; } return true; } };
      keep(paths, { action: "add", scope: "project", text: "Builds run with make" }, person);
      expect(handIno).toBeDefined();
      expect(readFileSync(file, "utf8")).toBe(handText);
      expect(statSync(file, { bigint: true }).ino).toBe(handIno!);
      expect(existsSync(undo) ? readFileSync(undo, "utf8") : "").toBe(stepsBefore);
    } finally { Math.random = random; }
  });

  test("a note changed again since its change is not undone over the newer words", () => {
    const at = seeded(8);
    const first = keepRecord(at.paths, { action: "add", scope: "user", text: "Deploys go out on Mondays" }, person).saved!;
    keep(at.paths, { action: "replace", scope: "user", target: first.id, text: "Deploys go out on Fridays" }, person);
    expect(undoChange(at.paths, first.id, first.at).undone).toBeUndefined();
    expect(noteItems(at.paths, "user").map((n) => n.body)).toContain("Deploys go out on Fridays");
  });
});

describe("a place's version is what it holds", () => {
  test("the same notes give the same version in any process, another state gives another, and taking a change back gives the first again", () => {
    const at = seeded(8), version = (): string => Object.values(placeVersions(at.paths)).join("|");
    const was = version();
    keep(at.paths, { action: "add", scope: "user", text: "A fact for a while" }, { today: TODAY, origin: "user" });
    expect(version()).not.toBe(was);
    undoNote(at);
    expect(version()).toBe(was);
  });

  test("a place pushed out of the index is checked again by its version when it is written, and the routine push-out is no warning", async () => {
    const at = seeded(8), warnings: string[] = [], hear = (w: Error): void => { warnings.push(w.message); };
    process.on("warning", hear);
    let held = first(at, {});
    for (let i = 0; i < 70; i++) memoryPage(seeded(4));
    const changes = await told(at, () => keep(at.paths, { action: "add", scope: "user", text: "Written after the push-out" }, { today: TODAY, origin: "user" }));
    for (const change of changes) { const merged = heldChange(held, change); held = merged === "ask" ? first(at, {}) : merged; }
    expect(held.items.map((n) => n.body)).toContain("Written after the push-out");
    await Promise.resolve();
    process.off("warning", hear);
    expect(warnings.filter((w) => w.includes("notes files"))).toEqual([]);
  });
});

describe("a change goes only to the conversations whose places hold it", () => {
  test("a note of one project is not said to another project; a note for you is said to both, each with its own last change", async () => {
    const a = seeded(8), b = { ...seeded(8) };
    b.paths = { ...b.paths, user: a.paths.user, computer: a.paths.computer };
    memoryPage(a);
    memoryPage(b);
    const projectChanges = await heardDuring(() => keep(a.paths, { action: "add", scope: "project", text: "Only project A builds with make" }, { today: TODAY, origin: "user" }));
    expect(projectChanges.flatMap((c) => laneChange(a, c) ?? []).length).toBeGreaterThan(0);
    expect(projectChanges.flatMap((c) => laneChange(b, c) ?? [])).toEqual([]);
    const forB = (await heardDuring(() => keep(a.paths, { action: "add", scope: "user", text: "The person reads Indonesian" }, { today: TODAY, origin: "user" }))).flatMap((c) => laneChange(b, c) ?? []);
    expect(forB.flatMap((c) => c.put.map((p) => p.note.body))).toContain("The person reads Indonesian");
    expect(forB.at(-1)!.undo?.title).toBe("The person reads Indonesian");
  });
});
