import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { FILLED_SMALL_PROMPT_BUDGET, READING_MARGIN, READING_TARGET_MS, SMALL_PROMPT_BUDGET, percentile, promptWeights, readingVerdict, retrievalTimes, type Retrieval } from "../src/weigh.ts";

const PATH_ROOM = tmpdir().length;

describe("the weight of the first request, empty and with the memory places full", () => {
  test("a small model stays inside its budget however much is remembered", async () => {
    const weights = await promptWeights(400);
    const of = (size: string, memory: string) => weights.find((w) => w.size === size && w.memory === memory)!;
    expect(of("small", "empty").chars).toBeLessThanOrEqual(SMALL_PROMPT_BUDGET + PATH_ROOM);
    expect(of("small", "full").chars).toBeLessThanOrEqual(FILLED_SMALL_PROMPT_BUDGET + PATH_ROOM);
    expect(of("small", "full").chars).toBeGreaterThan(of("small", "empty").chars + 500);
    expect(of("small", "full").chars).toBeLessThan(of("large", "full").chars);
    for (const w of weights) expect(w.tokens).toBeGreaterThan(w.chars / 5);
  }, 120_000);
});

describe("how long reading the notes takes each turn", () => {
  test("the middle and the slow end over many notes", async () => {
    expect(percentile([5, 1, 4, 2, 3], 50)).toBe(3);
    expect(percentile([5, 1, 4, 2, 3], 95)).toBe(5);
    const t = await retrievalTimes(500, 20);
    expect(t).toMatchObject({ notes: 500, turns: 20 });
    expect(t.readings).toHaveLength(19);
    expect(t.p50).toBeGreaterThan(0);
    expect(t.p95).toBeGreaterThanOrEqual(t.p50);
    expect(t.first).toBeGreaterThan(0);
    expect(t.ready).toBeGreaterThan(0);
    expect(t.changed).toBeGreaterThan(0);
  });
});

describe("the reading-speed limit of navvied-eval weigh", () => {
  const run = (o: Partial<Retrieval>): Retrieval => ({ size: "small", notes: 1, turns: 3, first: 1, ready: 1, p50: 1, p95: 1, changed: 1, readings: [1, 1], ...o });
  test("is within only when the slowest first reading after ready, the slowest reading after a note was kept and the p95 are under the target, and the middle has its margin", () => {
    const under = READING_TARGET_MS - 0.5;
    expect(readingVerdict([run({}), run({ ready: under, changed: under, readings: [under, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1] })]).within).toBe(true);
    expect(readingVerdict([run({}), run({ ready: READING_TARGET_MS })]).within).toBe(false);
    expect(readingVerdict([run({ changed: READING_TARGET_MS + 1 })]).within).toBe(false);
    expect(readingVerdict([run({ readings: [READING_TARGET_MS, READING_TARGET_MS] })]).within).toBe(false);
    expect(readingVerdict([run({ readings: [READING_TARGET_MS / READING_MARGIN, READING_TARGET_MS / READING_MARGIN, 1] })]).within).toBe(false);
  });
});
