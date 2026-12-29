import { changeIfPossible, writeAtomically } from "./state-file.ts";
import { isNumber, isText, shaped } from "./state-shape.ts";
import { readRecord } from "./job-record.ts";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { killTree, processStart } from "./platform.ts";

interface Entry { pid: number; start: string; owner: number; ownerStart: string }

const isEntry = shaped({ pid: isNumber, start: isText, owner: isNumber, ownerStart: isText });

const name = (owner: number, pid: number): string => `orphan-${owner}-${pid}.json`;
export const isOrphan = (file: string): boolean => file.startsWith("orphan-") && file.endsWith(".json");
const same = (pid: number, start: string, startOf: (pid: number) => string | undefined): boolean => startOf(pid) === start;

let own: string | undefined;
const ownStart = (startOf: (pid: number) => string | undefined): string | undefined => startOf === processStart ? (own ??= startOf(process.pid)) : startOf(process.pid);

export function track(dir: string, pid: number | undefined, startOf: (pid: number) => string | undefined = processStart): () => void {
  const start = pid === undefined ? undefined : startOf(pid), ownerStart = ownStart(startOf);
  if (pid === undefined || start === undefined || ownerStart === undefined) return () => {};
  const file = join(dir, name(process.pid, pid));
  changeIfPossible(file, () => writeAtomically(file, JSON.stringify({ pid, start, owner: process.pid, ownerStart } satisfies Entry), { durable: false }));
  return () => rmSync(file, { force: true });
}

export function sweep(dir: string, startOf: (pid: number) => string | undefined = processStart): number[] {
  const ended: number[] = [];
  let files: string[];
  try { files = readdirSync(dir).filter(isOrphan); } catch { return ended; }
  for (const f of files) {
    const file = join(dir, f);
    const r = readRecord<Entry>(file, isEntry);
    if (!r) continue;
    if (same(r.owner, r.ownerStart, startOf)) continue;
    if (same(r.pid, r.start, startOf)) { killTree({ pid: r.pid, kill: (signal) => process.kill(r.pid, signal) }); ended.push(r.pid); }
    rmSync(file, { force: true });
  }
  return ended;
}
