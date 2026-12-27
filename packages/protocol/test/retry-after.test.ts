import { describe, expect, test } from "bun:test";
import { MOST_RETRY_AFTER_MS, retryAfterMs, waitAskedMs } from "../src/retry-after.ts";

describe("how long a server asks to be left alone", () => {
  const now = Date.parse("Sat, 26 Dec 2026 10:00:00 GMT");
  test("in seconds, or until a moment written as an HTTP date", () => {
    expect(retryAfterMs("60", now)).toBe(60_000);
    expect(retryAfterMs(" 0 ", now)).toBe(0);
    expect(retryAfterMs("Sat, 26 Dec 2026 10:02:00 GMT", now)).toBe(120_000);
    expect(retryAfterMs("Sat, 26 Dec 2026 09:00:00 GMT", now)).toBe(0);
  });
  test("nothing, or anything else, says nothing", () => {
    for (const header of [null, undefined, "", "soon", "-5", "1.5", "26 Dec 2026 10:02:00"]) expect(retryAfterMs(header, now)).toBeUndefined();
  });
  test(`the wait kept to is at most ${MOST_RETRY_AFTER_MS / 60_000} minutes, and none when nothing was asked`, () => {
    expect(waitAskedMs("86400", now)).toBe(MOST_RETRY_AFTER_MS);
    expect(waitAskedMs("Sun, 27 Dec 2026 10:00:00 GMT", now)).toBe(MOST_RETRY_AFTER_MS);
    expect(waitAskedMs("soon", now)).toBe(0);
    expect(waitAskedMs("30", now)).toBe(30_000);
  });
});
