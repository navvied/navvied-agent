import { OWNER_ONLY } from "@navvied/engine";
import { appendFileSync, chmodSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";

export const MOST_LOG_BYTES = 262_144;
export const MOST_LINE_CHARS = 2000;
const LINE_BREAKERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
const OWNER_ONLY_FOLDER = 0o700;

const sizeOf = (path: string): number => {
  try { return statSync(path).size; } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return 0;
    throw error;
  }
};

export function appendRelayLog(path: string, line: string, now: () => number = Date.now): void {
  const entry = `${new Date(now()).toISOString()} ${line.replace(LINE_BREAKERS, " ").slice(0, MOST_LINE_CHARS)}\n`;
  mkdirSync(dirname(path), { recursive: true, mode: OWNER_ONLY_FOLDER });
  if (sizeOf(path) + Buffer.byteLength(entry) > MOST_LOG_BYTES) renameSync(path, `${path}.old`);
  appendFileSync(path, entry, { mode: OWNER_ONLY });
  if (process.platform !== "win32" && (statSync(path).mode & 0o777) !== OWNER_ONLY) chmodSync(path, OWNER_ONLY);
}

export function relayLog(path: string, report: (said: string) => void): (line: string) => void {
  let reported: string | undefined;
  return (line) => {
    try {
      appendRelayLog(path, line);
      reported = undefined;
    } catch (error) {
      const cause = error instanceof Error ? error.message : String(error);
      if (cause === reported) return;
      reported = cause;
      report(cause);
    }
  };
}
