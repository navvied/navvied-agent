import { describe, expect, test } from "bun:test";
import { MEMORY_PAGE, memoryMatches, heldChange, heldPage, memoryCounts, memoryDelta, memoryGroups, memoryPageOf, noteKey, type MemoryChange, type MemoryHeld, type MemoryListAsk, type MemoryNote, type MemoryPage, type MemoryScope, type MemoryView } from "../src/index.ts";
import { prng } from "./prng.ts";

const SCOPES: readonly MemoryScope[] = ["local", "project", "computer", "user"];
const note = (scope: MemoryScope, id: string, title: string, tags: string[] = []): MemoryNote => ({ id, scope, date: "2026-12-26", text: title, origin: "user", title, body: title, kind: "note", tags, status: "active", uses: 0 });
const head = (all: readonly MemoryNote[]) => ({ counts: memoryCounts(all), exportable: all.length > 0 });
const placeOf = (scope: MemoryScope): string => `place-${scope}`;
const versions: Record<string, number> = Object.fromEntries(SCOPES.map((s) => [placeOf(s), 1]));
const pageEvent = (all: readonly MemoryNote[], ask: MemoryListAsk): MemoryPage => ({ ev: "memory.notes", ...memoryPageOf(all, ask), ...(ask.scope ? { scope: ask.scope } : {}), ...(ask.find ? { find: ask.find } : {}), ...(ask.after ? { after: ask.after } : {}), versions: Object.fromEntries(Object.entries(versions).map(([k, v]) => [k, String(v)])), ...head(all) });
const changesOf = (before: readonly MemoryNote[], after: readonly MemoryNote[]): MemoryChange[] => SCOPES.flatMap((scope) => {
  const d = memoryDelta(before.filter((n) => n.scope === scope), after.filter((n) => n.scope === scope)), place = placeOf(scope);
  if (d !== "reset" && !d.put.length && !d.gone.length) return [];
  const from = versions[place]!, to = (versions[place] = from + 1);
  return [{ ev: "memory.changed", place, from: String(from), to: String(to), ...(d === "reset" ? { put: [], gone: [], reset: true as const } : d), ...head(after) }];
});
const changeEvent = (before: readonly MemoryNote[], after: readonly MemoryNote[]): MemoryChange => changesOf(before, after)[0]!;
const applied = (held: MemoryHeld, changes: readonly MemoryChange[]): MemoryHeld | "ask" => changes.reduce<MemoryHeld | "ask">((h, c) => (h === "ask" ? h : heldChange(h, c)), held);
const ask = (view: MemoryView, held?: MemoryHeld): MemoryListAsk => { const last = held?.items.at(-1); return { ...view, ...(last ? { after: noteKey(last), from: held!.items.length } : {}) }; };
const load = (all: readonly MemoryNote[], view: MemoryView, pages: number): MemoryHeld => {
  let held: MemoryHeld | undefined;
  for (let i = 0; i < pages && (!held || held.more); i++) held = heldPage(held, pageEvent(all, ask(view, held)), view) as MemoryHeld;
  return held!;
};
const fresh = (all: readonly MemoryNote[], view: MemoryView, count: number): string[] => all.filter((n) => (!view.scope || n.scope === view.scope)).slice(0, count).map(noteKey);
const keys = (h: MemoryHeld): string[] => h.items.map(noteKey);

describe("a bounded page of notes", () => {
  const all = Array.from({ length: 130 }, (_, i) => note(SCOPES[i % 4]!, `n${i}`, `Note ${i}`));

  test("the first page holds at most one page of notes and says there are more", () => {
    const page = memoryPageOf(all, {});
    expect(page.items).toHaveLength(MEMORY_PAGE);
    expect(page.more).toBe(true);
  });

  test("walking the pages by the last key gives every note once, in order, and then no more", () => {
    const held = load(all, {}, 10);
    expect(keys(held)).toEqual(all.map(noteKey));
    expect(held.more).toBe(false);
  });

  test("a place and a search are answered by the engine; a key that is gone falls back to the count held", () => {
    expect(memoryPageOf(all, { scope: "user" }).items.every((n) => n.scope === "user")).toBe(true);
    expect(memoryPageOf(all, { find: "note 12" }).items.map((n) => n.id)).toEqual(["n12", "n120", "n121", "n122", "n123", "n124", "n125", "n126", "n127", "n128", "n129"]);
    expect(memoryPageOf(all, { after: "user:gone", from: 50 }).items[0]!.id).toBe("n50");
  });

  test("a page for another view than the one shown is not taken", () => {
    const held = load(all, {}, 1);
    expect(heldPage(held, pageEvent(all, { scope: "user" }), {})).toBe(held);
  });
});

describe("a search finds whole words and the starts of words", () => {
  const n = (title: string, tags: string[] = []): MemoryNote => note("user", "x", title, tags);
  test("a number or a word in the middle of another is not a match; the start of a word is", () => {
    expect(memoryMatches(n("Note 15"), "note 5")).toBe(false);
    expect(memoryMatches(n("Note 15"), "note 1")).toBe(true);
    expect(memoryMatches(n("Deploys go out on Fridays"), "ploy")).toBe(false);
    expect(memoryMatches(n("Deploys go out on Fridays"), "deploy fri")).toBe(true);
  });
  test("messy input: case, accents, punctuation and Indonesian words are matched as typed", () => {
    expect(memoryMatches(n("Pakai bun test --timeout 30000"), "  BUN   Test ")).toBe(true);
    expect(memoryMatches(n("Café near the office"), "cafe")).toBe(true);
    expect(memoryMatches(n("Cafe near the office"), "café")).toBe(true);
    expect(memoryMatches(n("Perintah tes nya: bun-test"), "bun test")).toBe(true);
    expect(memoryMatches(n("Rilis tiap Jumat", ["deploy"]), "jumat, deploy!")).toBe(true);
    expect(memoryMatches(n("Rilis tiap Jumat"), "kamis")).toBe(false);
  });
  test("an empty search or one of only punctuation keeps every note", () => {
    expect(memoryMatches(n("Anything"), "")).toBe(true);
    expect(memoryMatches(n("Anything"), " ,.- ")).toBe(true);
  });
});

describe("after a change only the changed notes travel", () => {
  test("an added note is one put with the note before it, overall and in its place", () => {
    const before = [note("user", "a", "A"), note("project", "b", "B")], after = [...before, note("user", "c", "C")];
    expect(memoryDelta(before, after)).toEqual({ put: [{ note: after[2]!, after: "project:b" }], gone: [] });
  });

  test("an unchanged note is not sent, even when it is another object with the same content", () => {
    const before = [note("user", "a", "A")];
    expect(memoryDelta(before, [{ ...before[0]! }])).toEqual({ put: [], gone: [] });
  });

  test("more changes than a page, or untouched notes in another order, ask for the first page again", () => {
    const many = Array.from({ length: MEMORY_PAGE + 1 }, (_, i) => note("user", `n${i}`, `N${i}`));
    expect(memoryDelta([], many)).toBe("reset");
    const two = [note("user", "a", "A"), note("user", "b", "B")];
    expect(memoryDelta(two, [two[1]!, two[0]!])).toBe("reset");
  });
});

type Op = (all: MemoryNote[], r: () => number) => MemoryNote[];
const pick = (all: readonly unknown[], r: () => number): number => Math.floor(r() * all.length);
const OPS: Record<string, Op> = {
  add: (all, r) => [...all, note(SCOPES[pick(SCOPES, r)]!, `x${Math.floor(r() * 1e9).toString(36)}`, `Added ${all.length}`)],
  edit: (all, r) => { if (!all.length) return all; const at = pick(all, r); return all.map((n, i) => (i === at ? { ...n, body: `${n.body}, changed`, tags: r() < 0.5 ? ["style"] : [] } : n)); },
  forget: (all, r) => { if (!all.length) return all; const at = pick(all, r); return all.filter((_, i) => i !== at); },
  retire: (all, r) => { if (!all.length) return all; const at = pick(all, r); return all.filter((_, i) => i !== at); },
  move: (all, r) => { if (!all.length) return all; const at = pick(all, r), n = all[at]!; return [...all.filter((_, i) => i !== at), { ...n, scope: SCOPES[(SCOPES.indexOf(n.scope) + 1) % 4]! }]; },
};
const ordered = (all: readonly MemoryNote[]): MemoryNote[] => SCOPES.flatMap((s) => all.filter((n) => n.scope === s));

describe("a screen that holds part of the list stays equal to a fresh load after every change", () => {
  for (const view of [{}, { scope: "user" as const }]) {
    test(`view ${JSON.stringify(view)}: 400 random adds, edits, forgets, retires and moves`, () => {
      const r = prng(46);
      let all = ordered(Array.from({ length: 140 }, (_, i) => note(SCOPES[i % 4]!, `n${i}`, `Note ${i}`, i % 3 ? [] : ["style"])));
      let held = load(all, view, 2), asked = 0;
      for (let step = 0; step < 400; step++) {
        const name = Object.keys(OPS)[pick(Object.keys(OPS), r)]!;
        const next = ordered(OPS[name]!(all, r));
        const merged = applied(held, changesOf(all, next));
        all = next;
        if (merged === "ask") { asked++; held = load(all, view, 1); continue; }
        held = merged;
        expect(keys(held)).toEqual(fresh(all, view, held.items.length));
        expect(held.items).toEqual(all.filter((n) => keys(held).includes(noteKey(n))));
        if (r() < 0.1 && held.more) held = heldPage(held, pageEvent(all, ask(view, held)), view) as MemoryHeld;
      }
      expect(asked).toBe(0);
    });
  }

  test("a window that missed a change of a place asks for its first page again; one told twice keeps what it has", () => {
    const all = [note("user", "a", "A"), note("project", "b", "B")];
    const held = load(all, {}, 1);
    const one = [...all, note("user", "c", "C")], missed = changeEvent(all, one), two = [...one, note("user", "d", "D")], next = changeEvent(one, two);
    expect(heldChange(held, next)).toBe("ask");
    const caught = heldChange(held, missed) as MemoryHeld;
    expect(keys(caught)).toEqual(["user:a", "user:c", "project:b"]);
    expect(heldChange(caught, missed)).toEqual(caught);
    expect(keys(heldChange(caught, next) as MemoryHeld)).toContain("user:d");
  });

  test("a page that answers after the window's places changed again asks for the first page", () => {
    const all = [note("user", "a", "A")], held = load(all, {}, 1);
    const stale = { ...pageEvent(all, { after: "user:a" }), versions: { ...held.versions, [placeOf("user")]: "99" } };
    expect(heldPage(held, stale, {})).toBe("ask");
  });

  test("a search view asks for its first page again when a change touches it, and keeps itself when it does not", () => {
    const all = [note("user", "a", "Deploy on Friday"), note("user", "b", "Tabs")];
    expect(heldChange(load(all, { find: "deploy" }, 1), changeEvent(all, [...all, note("user", "c", "Deploy with pnpm")]))).toBe("ask");
    expect(keys(heldChange(load(all, { find: "deploy" }, 1), changeEvent(all, [...all, note("user", "d", "Spaces")])) as MemoryHeld)).toEqual(["user:a"]);
  });
});

describe("the groups of what is held", () => {
  test("headings and tags keep the order they are first met in, untagged notes first, every note once", () => {
    const many = Array.from({ length: 20_000 }, (_, i) => note(SCOPES[i % 4]!, `n${i}`, `N${i}`, i % 7 ? [`t${i % 997}`] : []));
    const groups = memoryGroups(many);
    expect(groups.filter((g) => g.heading === "You").map((g) => g.tag).slice(0, 3)).toEqual([undefined, "t3", "t11"]);
    expect(groups.map((g) => g.heading).filter((h, i, a) => a.indexOf(h) === i)).toEqual(["Private", "This project", "This computer", "You"]);
    expect(groups.reduce((sum, g) => sum + g.items.length, 0)).toBe(20_000);
  });
});
