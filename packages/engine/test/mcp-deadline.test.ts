import { describe, expect, test } from "bun:test";
import { Deadline, UNTIL_STOPPED } from "../src/mcp-deadline.ts";

describe("a request to a connected program", () => {
  test("a call with no limit runs until it is stopped, past any timer the program sets", async () => {
    const d = new Deadline(UNTIL_STOPPED);
    await new Promise<void>((after) => setTimeout(after, 5));
    expect(d.expired).toBe(false);
    d.end();
  });

  test("a call with a limit still ends when the limit is reached", async () => {
    const d = new Deadline(1);
    await new Promise<void>((after) => d.signal.addEventListener("abort", () => after(), { once: true }));
    expect(d.expired).toBe(true);
  });
});
