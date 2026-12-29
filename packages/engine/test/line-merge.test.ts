import { expect, test } from "bun:test";
import { takeBack } from "../src/line-merge.ts";

const text = (...lines: string[]): string => lines.map((l) => `${l}\n`).join("");

test("what was done is taken out and what came after it stays", () => {
  expect(takeBack(text("A", "b", "c", "d", "E"), text("A", "b", "c", "d", "e"), text("a", "b", "c", "d", "e"))).toBe(text("a", "b", "c", "d", "E"));
  expect(takeBack(text("mine", "a", "b"), text("a", "b", "new"), text("a", "b"))).toBe(text("mine", "a", "b"));
  expect(takeBack(text("mine", "a", "b", "new"), text("a", "b", "new"), text("a", "b"))).toBe(text("mine", "a", "b"));
  expect(takeBack(text("a", "b"), text("a", "b"), text("x"))).toBe(text("x"));
});

test("the same place changed by both, or lines that touch, are not guessed", () => {
  expect(takeBack(text("a", "Y"), text("a", "X"), text("a", "b"))).toBeUndefined();
  expect(takeBack(text("X", "Y"), text("X", "b"), text("a", "b"))).toBeUndefined();
});

test("a change the person has already taken back is not taken back twice", () => {
  expect(takeBack(text("a", "b", "c", "D"), text("X", "b", "c", "d"), text("a", "b", "c", "d"))).toBe(text("a", "b", "c", "D"));
});

test("line endings and a missing last line end stay as they are in the file", () => {
  expect(takeBack("A\r\nb\r\nc\r\nD", text("A", "b", "c", "d").slice(0, -1), text("a", "b", "c", "d").slice(0, -1))).toBe("a\r\nb\r\nc\r\nD");
  expect(takeBack("A\r\nb\nc\n", "A\nb\nC\n", "a\nb\nC\n")).toBeUndefined();
});

test("any two changes that do not touch come out as if the first had never been made", () => {
  let seed = 7;
  const random = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 400; round++) {
    const base = Array.from({ length: 24 }, () => `w${random(5)}`), mark = (from: number, who: string) => { const at = from + random(6), out = random(3); return { at, out, put: Array.from({ length: random(3) }, (_, i) => `${who}${round}${i}`) }; };
    const agent = mark(2, "agent"), person = mark(14, "person");
    const change = (lines: string[], c: ReturnType<typeof mark>, shift = 0): string[] => [...lines.slice(0, c.at + shift), ...c.put, ...lines.slice(c.at + shift + c.out)];
    const after = change(base, agent), current = change(after, person, agent.put.length - agent.out);
    expect(takeBack(text(...current), text(...after), text(...base))).toBe(text(...change(base, person)));
  }
});

test("large and wholly different texts end quickly", () => {
  const many = (who: string): string => Array.from({ length: 40_000 }, (_, i) => `${who} ${i}\n`).join("");
  expect(takeBack(many("a"), many("b"), many("c"))).toBeUndefined();
});
