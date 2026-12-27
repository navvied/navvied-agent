import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { lockedChange, writeAtomically } from "./state-file.ts";
import { recordText, settled, type MemoryRecord } from "./memory-records.ts";

export const NOTES_LEDGER = "notes-written.json";
const LEDGER_MOST = 5_000;
const cache = new Map<string, { stamp: number; prints: ReadonlySet<string> }>();

const isPrints = (v: unknown): v is string[] => Array.isArray(v) && v.every((p) => typeof p === "string");

export const recordPrint = (where: string, scope: string, r: MemoryRecord): string => createHash("sha256").update(`${where}\0${scope}\0${recordText(settled({ ...r, id: "" }))}`).digest("hex");

export function printsIn(ledger: string): ReadonlySet<string> {
  let stamp: number;
  try { stamp = statSync(ledger).mtimeMs; } catch { return new Set(); }
  const seen = cache.get(ledger);
  if (seen?.stamp === stamp) return seen.prints;
  let prints: string[] = [];
  try { const read: unknown = JSON.parse(readFileSync(ledger, "utf8")); if (isPrints(read)) prints = read; } catch { prints = []; }
  const set = new Set(prints);
  cache.set(ledger, { stamp, prints: set });
  return set;
}

function changePrints(ledger: string, change: (prints: string[]) => string[]): void {
  lockedChange(ledger, () => {
    const next = change([...printsIn(ledger)]).slice(-LEDGER_MOST);
    writeAtomically(ledger, JSON.stringify(next), { durable: false });
    cache.set(ledger, { stamp: statSync(ledger).mtimeMs, prints: new Set(next) });
  });
}

export const addPrint = (ledger: string, print: string): void => changePrints(ledger, (prints) => [...prints.filter((p) => p !== print), print]);
export const dropPrint = (ledger: string, print: string): void => changePrints(ledger, (prints) => prints.filter((p) => p !== print));
export const hasPrint = (ledger: string, print: string): boolean => printsIn(ledger).has(print);
