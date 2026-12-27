import { describe, expect, test } from "bun:test";
import { CARRIED_OUTPUT, carriedStepOf, partsToSend, replayOf, savedStepOf, validateCommand, withinChars, withoutSummaries, type HistoryItem } from "../src/index.ts";

describe("a saved step read from somewhere else", () => {
  test("keeps only the fields of a step, of the right kind, and a helper only as a count of items back", () => {
    expect(savedStepOf({ status: "running", input: { command: "ls" }, output: 5, code: "1", parent: 2, k: "user", id: "x" })).toEqual({ input: { command: "ls" }, parent: 2 });
    expect(savedStepOf({ parent: -1 })).toEqual({});
    expect(savedStepOf({ parent: 1.5 })).toEqual({});
    expect(savedStepOf("Bash")).toBeUndefined();
  });

  test("carried to another place, a long output is cut and says so", () => {
    expect(carriedStepOf({ output: "x".repeat(CARRIED_OUTPUT + 5) })).toEqual({ output: "x".repeat(CARRIED_OUTPUT), truncated: true });
    expect(carriedStepOf({ output: "short", code: 0 })).toEqual({ output: "short", code: 0 });
    expect(carriedStepOf({ input: { file_path: "a", content: "c".repeat(CARRIED_OUTPUT + 1) } })).toEqual({ input: { file_path: "a", content: "c".repeat(CARRIED_OUTPUT) } });
  });
});

describe("a conversation sent where summaries are not taken", () => {
  test("a helper's step still points at its helper once the summaries before it are gone", () => {
    const items: HistoryItem[] = [
      { k: "user", text: "go" }, { k: "tool", text: "Agent", step: {} }, { k: "summary", text: "" },
      { k: "tool", text: "Read", step: { parent: 2, output: "a" } }, { k: "summary", text: "" }, { k: "tool", text: "Grep", step: { parent: 4 } },
    ];
    const kept = withoutSummaries(items);
    expect(kept.map((i) => i.text)).toEqual(["go", "Agent", "Read", "Grep"]);
    expect(kept[2]!.step).toEqual({ parent: 1, output: "a" });
    expect(kept[3]!.step).toEqual({ parent: 2 });
  });
});

describe("a conversation kept within a size", () => {
  test("the oldest outputs are cut first, marked as cut, until it fits; the words and commands stay", () => {
    const items: HistoryItem[] = [0, 1, 2].map((n) => ({ k: "tool", text: "Bash", step: { input: { command: `c${n}` }, output: "y".repeat(1000) } }));
    const fit = withinChars(items, 2500);
    expect(JSON.stringify(fit).length).toBeLessThanOrEqual(2500);
    expect(fit.map((i) => i.step?.output?.length)).toEqual([0, 1000, 1000]);
    expect(fit[0]!.step).toEqual({ input: { command: "c0" }, output: "", truncated: true });
    expect(withinChars(items, 1_000_000)).toEqual(items);
  });
});

describe("a conversation received from another computer", () => {
  const receive = (items: unknown[]) => validateCommand({ cmd: "receive", id: "c1", title: "t", updated: 1, part: 0, parts: 1, items });

  test("keeps each step, cleaned and cut to what a part carries", () => {
    const got = receive([{ k: "tool", text: "Bash", step: { input: { command: "ls -la" }, output: "o".repeat(CARRIED_OUTPUT + 1), code: 0, k: "user" } }, { k: "tool", text: "Read", step: { parent: 1, output: "a" } }]);
    expect(got.ok).toBe(true);
    const items = (got as { value: { items: HistoryItem[] } }).value.items;
    expect(items[0]).toEqual({ k: "tool", text: "Bash", step: { input: { command: "ls -la" }, output: "o".repeat(CARRIED_OUTPUT), code: 0, truncated: true } });
    expect(items[1]).toEqual({ k: "tool", text: "Read", step: { parent: 1, output: "a" } });
  });

  test("a step only on a tool, and an item from an older computer without one is taken as it is", () => {
    const items = (receive([{ k: "user", text: "hi", step: { output: "x" } }, { k: "tool", text: "Bash" }]) as { value: { items: HistoryItem[] } }).value.items;
    expect(items).toEqual([{ k: "user", text: "hi" }, { k: "tool", text: "Bash" }]);
  });
});

describe("a long conversation sent to another computer", () => {
  const longTalk = (): HistoryItem[] => Array.from({ length: 400 }, (_, n): HistoryItem[] => [
    ...(n % 10 === 0 ? [{ k: "user" as const, text: `step ${n} ${"u".repeat(3000)}` }, { k: "assistant" as const, text: `on it ${n} ${"a".repeat(3000)}` }] : []),
    { k: "tool", text: "Bash", step: { input: { command: `make part-${n}` }, output: `${n}:${"o".repeat(CARRIED_OUTPUT - 8)}`, code: 0, status: "done" } },
  ]).flat();
  const received = (parts: HistoryItem[][]) => parts.map((items, part) => validateCommand({ cmd: "receive", id: "c1", title: "t", updated: 1, part, parts: parts.length, items }));

  test("400 steps of long output fit the parts the other computer takes, and every message and step arrives; the newest outputs stay whole", () => {
    const items = longTalk();
    const parts = partsToSend(items);
    const got = received(parts);
    expect(got.every((r) => r.ok)).toBe(true);
    const arrived = got.flatMap((r) => (r as { value: { items: HistoryItem[] } }).value.items);
    expect(arrived.map((i) => [i.k, i.text])).toEqual(items.map((i) => [i.k, i.text]));
    const steps = arrived.filter((i) => i.k === "tool");
    expect(steps.map((i) => i.step?.input)).toEqual(Array.from({ length: 400 }, (_, n) => ({ command: `make part-${n}` })));
    expect(steps.every((i) => i.step?.code === 0 && i.step.status === "done")).toBe(true);
    expect(steps.at(-1)!.step!.output).toBe(items.at(-1)!.step!.output!);
    const cut = steps.findIndex((i) => !i.step?.truncated);
    expect(steps.slice(cut).every((i) => !i.step?.truncated)).toBe(true);
  });

  test("when cutting every output is not enough, the oldest inputs are shortened next and the newest stay whole; every step still arrives", () => {
    const items: HistoryItem[] = Array.from({ length: 800 }, (_, n) => ({ k: "tool", text: "Write", step: { input: { file_path: `f${n}.ts`, content: "c".repeat(CARRIED_OUTPUT) }, output: "o".repeat(CARRIED_OUTPUT) } }));
    const parts = partsToSend(items);
    const arrived = received(parts).flatMap((r) => (r as { ok: true; value: { items: HistoryItem[] } }).value.items);
    expect(arrived).toHaveLength(800);
    expect(arrived.map((i) => (i.step?.input as { file_path: string }).file_path)).toEqual(items.map((_, n) => `f${n}.ts`));
    expect(arrived[0]!.step).toMatchObject({ output: "", truncated: true });
    expect((arrived[0]!.step!.input as { content: string }).content.length).toBeLessThan(CARRIED_OUTPUT);
    expect(arrived.at(-1)!.step!.input).toEqual(items.at(-1)!.step!.input);
  });

  test("a conversation too big for every part even without its outputs is not split into parts that would be refused", () => {
    const items: HistoryItem[] = Array.from({ length: 9001 }, (_, n) => ({ k: "user", text: `${n}` }));
    expect(partsToSend(items)).toEqual([]);
  });
});

describe("a saved conversation played back as the events it was made of", () => {
  test("each turn ends, each step starts with its input and ends with its result, and a helper ends after its own steps", () => {
    const items: HistoryItem[] = [
      { k: "user", text: "one", qid: "q1" }, { k: "tool", text: "Agent", step: { status: "done", input: { description: "d" }, output: "ok" } },
      { k: "tool", text: "Grep", step: { status: "error", parent: 1, input: { pattern: "x" }, output: "Error: none" } }, { k: "assistant", text: "said" },
      { k: "summary", text: "" }, { k: "user", text: "two" }, { k: "tool", text: "Bash", step: { status: "done", input: { command: "ls" }, output: "a", code: 0, ms: 4, startedAt: 9 } },
    ];
    expect(replayOf(items)).toEqual([
      { ev: "user", qid: "q1", text: "one" },
      { ev: "tool", id: "saved-1", name: "Agent", status: "running", input: { description: "d" } },
      { ev: "tool", id: "saved-2", name: "Grep", status: "running", input: { pattern: "x" }, parent: "saved-1" },
      { ev: "tool", id: "saved-2", name: "Grep", status: "error", input: { pattern: "x" }, output: "Error: none", parent: "saved-1" },
      { ev: "tool", id: "saved-1", name: "Agent", status: "done", input: { description: "d" }, output: "ok" },
      { ev: "text", text: "said" },
      { ev: "done", stop: "end_turn" },
      { ev: "user", qid: "saved-5", text: "two" },
      { ev: "tool", id: "saved-6", name: "Bash", status: "running", input: { command: "ls" } },
      { ev: "tool", id: "saved-6", name: "Bash", status: "done", input: { command: "ls" }, output: "a", code: 0, ms: 4, startedAt: 9 },
      { ev: "done", stop: "end_turn" },
    ]);
    expect(replayOf([{ k: "tool", text: "Read" }])).toEqual([{ ev: "tool", id: "saved-0", name: "Read", status: "running" }, { ev: "tool", id: "saved-0", name: "Read", status: "done" }, { ev: "done", stop: "end_turn" }]);
  });
});
