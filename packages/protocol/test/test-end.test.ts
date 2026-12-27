import { describe, expect, test } from "bun:test";
import { waitUntil } from "./support/test-end.ts";

const LIMIT_MS = 30;

describe("a wait belongs to the test that started it", () => {
  let left: Promise<void> | undefined;
  let polls = 0, deadline = 0;

  test("a test ends while a wait it started is still open", () => {
    deadline = Date.now() + LIMIT_MS;
    left = waitUntil(() => { polls++; return false; }, LIMIT_MS);
    expect(polls).toBe(1);
  });

  test("the wait left behind is never asked again and does not fail the next test when its limit passes", async () => {
    const seen = polls;
    await waitUntil(() => Date.now() > deadline + LIMIT_MS, 10 * LIMIT_MS);
    expect(Bun.peek.status(left!)).toBe("pending");
    expect(polls).toBe(seen);
  });
});
