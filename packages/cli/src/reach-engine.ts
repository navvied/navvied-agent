import { ChildEnv, spawn } from "@navvied/engine";
import { closeSync, mkdirSync, openSync, watch } from "node:fs";
import { dirname } from "node:path";
import { engineLogPath, enginePath } from "./config.ts";
import { selfArgv } from "./create.ts";
import { readEngineRecord, type EngineRecord } from "./engine-registry.ts";

type Env = Record<string, string | undefined>;

export const READY_LINE = "navvied-ready";
export const ALREADY_RUNNING_EXIT = 75;
const START_WAIT_MS = 20_000;
const PROBE_WAIT_MS = 2_000;

export interface ReachOptions {
  command?: readonly string[];
  waitMs?: number;
}

export async function engineAnswers(record: EngineRecord): Promise<boolean> {
  try {
    const answer = await fetch(`http://127.0.0.1:${record.port}/api/info`, { headers: { authorization: `Bearer ${record.token}` }, signal: AbortSignal.timeout(PROBE_WAIT_MS) });
    await answer.arrayBuffer();
    return answer.ok;
  } catch { return false; }
}

async function runningEngine(env: Env): Promise<EngineRecord | undefined> {
  const record = readEngineRecord(env);
  return record && (await engineAnswers(record)) ? record : undefined;
}

export async function reachEngine(env: Env, options: ReachOptions = {}): Promise<EngineRecord> {
  const found = await runningEngine(env);
  if (found) return found;
  const waitMs = options.waitMs ?? START_WAIT_MS;
  const deadline = AbortSignal.timeout(waitMs);
  const registered = registeredAndAnswering(env, deadline);
  const failed = startDetached(env, options.command ?? [...selfArgv(), "engine"]);
  const record = await Promise.race([registered, failed]);
  if (record) return record;
  throw new Error(`navvied's engine did not answer within ${Math.round(waitMs / 1000)} s. Its log is ${engineLogPath(env)}.`);
}

function registeredAndAnswering(env: Env, deadline: AbortSignal): Promise<EngineRecord | undefined> {
  const folder = dirname(enginePath(env));
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  return new Promise((resolve) => {
    let looking = false, again = false;
    const watcher = watch(folder, () => { void look(); });
    const end = (record: EngineRecord | undefined): void => { watcher.close(); resolve(record); };
    const look = async (): Promise<void> => {
      if (looking) { again = true; return; }
      looking = true;
      do {
        again = false;
        const record = await runningEngine(env);
        if (record) { end(record); return; }
      } while (again);
      looking = false;
    };
    deadline.addEventListener("abort", () => end(undefined), { once: true });
    void look();
  });
}

const set = (env: Env): Record<string, string> => Object.fromEntries(Object.entries(env).flatMap(([name, value]) => (value === undefined ? [] : [[name, value]])));

function startDetached(env: Env, command: readonly string[]): Promise<never> {
  const [program, ...args] = command;
  const log = openSync(engineLogPath(env), "a", 0o600);
  const child = spawn(program!, args, { detached: true, stdio: ["ignore", "ignore", log], env: ChildEnv.forNavvied().with(set(env)), windowsHide: true });
  closeSync(log);
  child.unref();
  return new Promise<never>((_, reject) => {
    child.once("error", (error) => reject(new Error(`navvied's engine could not be started: ${error.message}`)));
    child.once("exit", (code) => { if (code !== ALREADY_RUNNING_EXIT) reject(new Error(`navvied's engine stopped while starting (exit ${code}). Its log is ${engineLogPath(env)}.`)); });
  });
}
