import { systemLocks, writeAtomically, type FolderLock } from "@navvied/engine";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { engineLockDir, enginePath } from "./config.ts";

type Env = Record<string, string | undefined>;

export interface EngineRecord { pid: number; port: number; token: string; version: string; protocol: number }

const isRecord = (value: unknown): value is EngineRecord => {
  const r = value as EngineRecord;
  return typeof r === "object" && r !== null && Number.isInteger(r.pid) && Number.isInteger(r.port) && r.port > 0 && typeof r.token === "string" && r.token.length > 0 && typeof r.version === "string" && Number.isInteger(r.protocol);
};

export function readEngineRecord(env: Env): EngineRecord | undefined {
  let text: string;
  try { text = readFileSync(enginePath(env), "utf8"); } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch { return undefined; }
}

export const writeEngineRecord = (env: Env, record: EngineRecord): void => { writeAtomically(enginePath(env), `${JSON.stringify(record)}\n`); };

export function holdTheEngine(env: Env, waitMs = 0): FolderLock | undefined {
  const folder = engineLockDir(env);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const real = realpathSync(folder);
  return systemLocks(real, `engine:${real}`, waitMs);
}
