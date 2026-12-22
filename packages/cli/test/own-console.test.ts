import { expect, test } from "bun:test";
import { giveTheEngineAConsole, type ConsoleCalls } from "../src/own-console.ts";

const fake = (window: bigint, allocates: boolean, visible = false): { calls: () => ConsoleCalls; allocated: () => number } => {
  let now = window, allocated = 0;
  return { calls: () => ({ window: () => now, allocate: () => { allocated++; if (allocates) now = 7n; return allocates; }, visible: () => visible }), allocated: () => allocated };
};

test("on Windows an engine started without a console makes a hidden one of its own, so the programs it starts share it", () => {
  const none = fake(0n, true);
  expect(giveTheEngineAConsole("win32", none.calls)).toBe("made hidden");
  expect(none.allocated()).toBe(1);
  const had = fake(3n, true);
  expect(giveTheEngineAConsole("win32", had.calls)).toBe("had one");
  expect(had.allocated()).toBe(0);
  expect(giveTheEngineAConsole("win32", fake(0n, false).calls)).toBe("not made");
  expect(giveTheEngineAConsole("win32", fake(0n, true, true).calls)).toBe("made visible");
  expect(giveTheEngineAConsole("linux", () => { throw new Error("no Windows calls elsewhere"); })).toBe("not needed here");
});
