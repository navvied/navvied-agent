import { describe, expect, test } from "bun:test";
import { memoryForPrograms, sessionRoom } from "../src/session-room.ts";

const GB = 1024 ** 3;

describe("how many conversations may be answered at once", () => {
  test("follows the memory of the computer", () => {
    expect([8, 16, 64].map((gb) => sessionRoom(gb * GB))).toEqual([8, 16, 64]);
  });

  test("is never less than one", () => {
    expect(sessionRoom(GB / 4)).toBe(1);
  });

  test("a limit the system sets for this program counts instead of the whole computer", () => {
    expect(memoryForPrograms(64 * GB, 2 * GB)).toBe(2 * GB);
  });

  test("no limit, or one larger than the computer, leaves the memory of the computer", () => {
    expect(memoryForPrograms(8 * GB, 0)).toBe(8 * GB);
    expect(memoryForPrograms(8 * GB, undefined)).toBe(8 * GB);
    expect(memoryForPrograms(8 * GB, 2 ** 63)).toBe(8 * GB);
  });
});
