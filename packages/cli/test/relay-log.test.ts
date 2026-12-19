import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MOST_LINE_CHARS, MOST_LOG_BYTES, appendRelayLog, relayLog } from "../src/relay-log.ts";

describe("what the relay link has to report", () => {
  test("goes to a file only its owner can read, with its time, and the file never grows past its limit", () => {
    const dir = mkdtempSync(join(tmpdir(), "relay-log-"));
    try {
      const path = join(dir, "state", "relay.log");
      appendRelayLog(path, "navvied relay: first", () => Date.UTC(2026, 0, 2, 3, 4, 5));
      expect(readFileSync(path, "utf8")).toBe("2026-01-02T03:04:05.000Z navvied relay: first\n");
      if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
      const long = "x".repeat(1000);
      for (let i = 0; i < (MOST_LOG_BYTES / 1000) * 3; i++) appendRelayLog(path, long, () => 0);
      expect(statSync(path).size).toBeLessThanOrEqual(MOST_LOG_BYTES);
      expect(statSync(`${path}.old`).size).toBeLessThanOrEqual(MOST_LOG_BYTES);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("a file that others could read is closed to them when the next line is written", () => {
    const dir = mkdtempSync(join(tmpdir(), "relay-log-"));
    try {
      const path = join(dir, "relay.log");
      writeFileSync(path, "old\n");
      chmodSync(path, 0o644);
      appendRelayLog(path, "new", () => 0);
      if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("a log that cannot be written never throws, says so once for each cause, and writes again as soon as it can", () => {
    const dir = mkdtempSync(join(tmpdir(), "relay-log-"));
    try {
      const blocker = join(dir, "state");
      writeFileSync(blocker, "a file where the folder should be");
      const path = join(blocker, "relay.log");
      const reported: string[] = [];
      const log = relayLog(path, (said) => reported.push(said));
      expect(() => { log("one"); log("two"); }).not.toThrow();
      expect(reported).toHaveLength(1);
      rmSync(blocker);
      log("three");
      expect(readFileSync(path, "utf8")).toContain("three");
      rmSync(path);
      mkdirSync(path);
      log("four");
      log("five");
      expect(reported).toHaveLength(2);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("one entry is one line of limited length, whatever it is given, and neither file passes the limit", () => {
    const dir = mkdtempSync(join(tmpdir(), "relay-log-"));
    try {
      const path = join(dir, "relay.log");
      appendRelayLog(path, "error code a\nforged line\r\u2028another\u0000", () => 0);
      expect(readFileSync(path, "utf8")).toBe("1970-01-01T00:00:00.000Z error code a forged line another \n");
      for (let i = 0; i < 6; i++) appendRelayLog(path, "y".repeat(MOST_LOG_BYTES), () => 0);
      for (let i = 0; i < 400; i++) appendRelayLog(path, "z".repeat(MOST_LINE_CHARS), () => 0);
      for (const file of [path, `${path}.old`]) expect(statSync(file).size).toBeLessThanOrEqual(MOST_LOG_BYTES);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
