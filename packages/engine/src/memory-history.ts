import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { MEMORY_LOST_HOWS, type MemoryLostHow } from "@navvied/protocol";
import { lockedChange, writeAtomically } from "./state-file.ts";
import { parseRecords, recordText, type MemoryRecord } from "./memory-records.ts";

export const HISTORY_FILE = "memory.history.md";
export const HISTORY_MOST = 50;

export interface Lost { id: string; at: number; how: MemoryLostHow; record: MemoryRecord }
export interface Arriving { id: string; record?: MemoryRecord }

const LOST_LINE = /^- lost: (\d+)(?:, ([a-z]+))?\s*$/m;
export const historyFile = (memory: string): string => join(dirname(memory), HISTORY_FILE);
const isHow = (v: string | undefined): v is MemoryLostHow => MEMORY_LOST_HOWS.includes(v as MemoryLostHow);
const lostText = (l: Lost): string => recordText(l.record).replace("\n", `\n- lost: ${l.at}, ${l.how}\n`);

export const recordHash = (r: MemoryRecord): string => createHash("sha256").update(recordText(r)).digest("hex");

function historyText(memory: string): string {
  try { return readFileSync(historyFile(memory), "utf8"); } catch { return ""; }
}

export function lostVersions(memory: string): Lost[] {
  return parseRecords(historyText(memory)).read.flatMap(({ text, was }) => {
    if (!was.id) return [];
    const line = LOST_LINE.exec(text.split(/\n\s*\n/)[0] ?? ""), how = line?.[2];
    return [{ id: was.id, at: Number(line?.[1] ?? 0), how: isHow(how) ? how : "changed", record: was }];
  });
}

export function lostTo(here: ReadonlyMap<string, MemoryRecord>, arriving: readonly Arriving[], synced: (id: string) => string | undefined): Omit<Lost, "at">[] {
  return arriving.flatMap(({ id, record }): Omit<Lost, "at">[] => {
    const mine = here.get(id), base = synced(id);
    if (mine && recordHash(mine) !== base && (!record || recordText(mine) !== recordText(record))) return [{ id, how: record ? "changed" : "forgotten", record: mine }];
    if (!mine && base !== undefined && record && recordHash(record) !== base) return [{ id, how: "kept", record }];
    return [];
  });
}

export function keepLost(memory: string, lost: readonly Omit<Lost, "at">[], now = Date.now()): void {
  if (!lost.length) return;
  const file = historyFile(memory);
  lockedChange(file, () => {
    const had = lostVersions(memory);
    const first = Math.max(now, (had.at(-1)?.at ?? 0) + 1);
    const all = [...had, ...lost.map((l, i) => ({ ...l, at: first + i }))].slice(-HISTORY_MOST);
    writeAtomically(file, all.map(lostText).join(""), { mode: "kept" });
  }, { mode: "kept" });
}
