import { expect, test } from "bun:test";
import { retryLine, waitWords } from "../src/retry-words.ts";

test("a wait is said in the units a person counts in", () => {
  expect([3, 119, 120, 1801, 3600, 5 * 3600 + 20 * 60, 26 * 3600].map(waitWords)).toEqual(["3 s", "119 s", "2 min", "31 min", "1 h", "5 h 20 min", "1 d 2 h"]);
  expect(retryLine({ reason: "the model is busy", attempt: 2, of: 8, inSeconds: 3 })).toBe("The model is busy. Trying again in 3 s (try 2 of 8).");
  expect(retryLine({ reason: "the model's limit is reached", attempt: 1, of: 1, inSeconds: 7200 })).toBe("The model's limit is reached. Trying again in 2 h.");
});
