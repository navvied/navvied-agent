import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MEMORY_FILE, memoryText, readyMemory, type MemoryPaths } from "../src/index.ts";
import { recordText, type MemoryRecord } from "../src/memory-records.ts";
import { NOTES_LEDGER } from "../src/notes-written.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), "navvied-memory-index-")); dirs.push(d); return d; };
afterAll(hook("the memory index test removes what it made", async () => { await removeTrees(dirs); }), HOOK_MS);

const WORDS = "fix test tests testing deploy deploys delpoy release relase format formatting server servers database branch label labels review café naïve 数据库迁移 run check before after topic2 topic4 internationalization the a of and is".split(" ");
const KINDS: readonly MemoryRecord["kind"][] = ["note", "note", "note", "instruction", "user", "soul", "lesson"];
const STORES = 12, TURNS = 12, EDIT_CHANCE = 0.4, MOST_NOTES = 120;

function random(seed: number) {
  let state = seed;
  const next = (): number => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!;
  const sentence = (n: number): string => `${Array.from({ length: n }, () => pick(WORDS)).join(" ")}.`;
  return { next, pick, sentence };
}

type Random = ReturnType<typeof random>;

const placesIn = (root: string): MemoryPaths & { folders: string[] } => ({
  user: join(root, "config", MEMORY_FILE), computer: join(root, "config", "computer-memory.md"), project: join(root, "project", ".navvied", MEMORY_FILE),
  local: join(root, "project", ".navvied", "local", MEMORY_FILE), folders: [join(root, "project", "a", ".navvied", MEMORY_FILE), join(root, "project", "b", ".navvied", MEMORY_FILE)],
});
const filesOf = (p: ReturnType<typeof placesIn>): string[] => [p.user!, p.computer!, p.project!, p.local!, ...p.folders];

const record = (r: Random, id: string, body: string): string =>
  recordText({ id, title: body, body, kind: r.pick(KINDS), tags: [], status: "active", ...(r.next() < 0.1 ? { evidence: "imported from another tool" } : {}) });

function edit(r: Random, file: string, bodies: string[]): void {
  const blocks = readFileSync(file, "utf8").split(/^(?=## )/m), head = blocks.shift() ?? "";
  const at = Math.floor(r.next() * Math.max(1, blocks.length)), what = r.next();
  if (blocks.length && what < 0.25) blocks.splice(at, 1);
  else if (blocks.length && what < 0.5) blocks[at] = blocks[at]!.replace(/\n\n$/, ` ${r.pick(WORDS)}\n\n`);
  else if (blocks.length && what < 0.65) blocks[at] = blocks[at]!.replace("- status: active", "- status: retired");
  else if (blocks.length && what < 0.8) blocks[at] = blocks[at]!.replace(/\n\n$/, `\n- 2026-12-01: ${r.sentence(4)} <!--zz${Math.floor(r.next() * 1e6).toString(36)}-->\n\n`);
  else { const body = r.sentence(5); bodies.push(body); blocks.splice(at, 0, record(r, `nw${Math.floor(r.next() * 1e6).toString(36)}`, body)); }
  writeFileSync(file, head + blocks.join(""));
}

const ledgerOf = (p: MemoryPaths): string => join(dirname(p.user!), NOTES_LEDGER);

function coldCopy(live: ReturnType<typeof placesIn>): ReturnType<typeof placesIn> {
  const copy = placesIn(temp());
  filesOf(live).forEach((file, i) => {
    const to = filesOf(copy)[i]!;
    mkdirSync(dirname(to), { recursive: true });
    cpSync(file, to);
  });
  if (existsSync(ledgerOf(live))) cpSync(ledgerOf(live), ledgerOf(copy));
  return copy;
}

describe("the notes read through the kept index are the notes read from the files afresh", () => {
  test("over random stores, requests, meanings, both model sizes and edits between turns, every turn reads the same as a first reading of a copy", async () => {
    const r = random(7);
    let compared = 0, edits = 0;
    for (let store = 0; store < STORES; store++) {
      const live = placesIn(temp()), bodies: string[] = [];
      filesOf(live).forEach((file, n) => {
        mkdirSync(dirname(file), { recursive: true });
        const count = Math.floor(r.next() * (store % 3 ? MOST_NOTES / 4 : MOST_NOTES));
        writeFileSync(file, `# What navvied remembers\n\n${Array.from({ length: count }, (_, i) => { const body = r.sentence(3 + Math.floor(r.next() * 14)); bodies.push(body); return record(r, `f${n}${i.toString(36).padStart(4, "0")}`, body); }).join("")}`);
      });
      if (store % 2) await readyMemory(live);
      for (let turn = 0; turn < TURNS; turn++) {
        if (r.next() < EDIT_CHANCE) { edit(r, r.pick(filesOf(live)), bodies); edits++; }
        const request = r.sentence(1 + Math.floor(r.next() * 8)), small = r.next() < 0.5;
        const meaning = r.next() < 0.4 ? new Map(Array.from({ length: 1 + Math.floor(r.next() * 20) }, () => [r.pick(bodies), Math.round(r.next() * 4) / 4] as const)) : undefined;
        const kept = memoryText(live, request, meaning, small);
        expect(kept).toBe(memoryText(coldCopy(live), request, meaning, small));
        compared++;
      }
    }
    expect(compared).toBe(STORES * TURNS);
    expect(edits).toBeGreaterThan(STORES * TURNS * EDIT_CHANCE * 0.5);
  }, 60_000);
});
