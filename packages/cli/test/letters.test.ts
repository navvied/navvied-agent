import { expect, test } from "bun:test";
import { Letters, pauseFor, type Letter } from "../src/letters.ts";

const letter = (text: string): Letter => ({ computer: "one", agent: "rio", name: "Rio", at: 0, message: { to: "rio", from: "you", text, hop: 0 } as Letter["message"] });

test("a message written the moment the one before it arrived goes out too, without waiting for anything else", async () => {
  const arrived: string[] = [];
  const letters = new Letters({
    away: { message: async (_computer, m) => { arrived.push(m.text); return { ok: true, msg: "" }; } },
    now: () => 0, retryMs: [], pause: pauseFor, closing: new AbortController().signal,
    changed: () => undefined, lost: () => undefined, undelivered: () => undefined,
  });
  await letters.send(letter("first"));
  await letters.send(letter("second"));
  await letters.send(letter("third"));
  expect(arrived).toEqual(["first", "second", "third"]);
  expect(letters.all()).toEqual([]);
});
