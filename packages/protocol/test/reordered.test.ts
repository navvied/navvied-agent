import { describe, expect, test } from "bun:test";
import { reordered, validateCommand } from "../src/index.ts";

const order = (items: string, ids: string): string => reordered([...items], [...ids], (c) => (c === "-" ? undefined : c)).join("");

describe("a new order", () => {
  test("the named ones take the places they hold together, the rest stay", () => {
    expect(order("abc", "cab")).toBe("cab");
    expect(order("abcd", "db")).toBe("adcb");
    expect(order("a-bc", "ca")).toBe("c-ba");
  });
  test("an item that is a list itself stays whole", () => {
    expect(reordered([["a", 1], ["b", 2]] as const, ["b", "a"], ([id]) => id)).toEqual([["b", 2], ["a", 1]]);
  });
  test("one that is gone, or named twice, changes nothing for the others", () => {
    expect(order("abc", "xcxa")).toBe("cba");
    expect(order("abc", "ccaa")).toBe("cba");
    expect(order("abc", "b")).toBe("abc");
  });
  test("a command with no ids or ids that are not words is refused", () => {
    expect(validateCommand({ cmd: "queue.order", qids: ["a", "b"] })).toEqual({ ok: true, value: { cmd: "queue.order", qids: ["a", "b"] } });
    for (const qids of [undefined, [], "a", [1], [""]]) expect(validateCommand({ cmd: "queue.order", qids }).ok).toBe(false);
  });
});
