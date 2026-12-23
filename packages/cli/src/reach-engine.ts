import { ChildEnv, spawn } from "@navvied/engine";
import { MOST_STOP_WAIT_S, PROTOCOL_VERSION } from "@navvied/protocol";
import { closeSync, mkdirSync, openSync, watch } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { engineLogPath, enginePath } from "./config.ts";
import { selfArgv } from "./create.ts";
import { readEngineRecord, type EngineRecord } from "./engine-registry.ts";
import { VERSION } from "./help.ts";
import { askToStop, untilGone } from "./stop-engine.ts";

type Env = Record<string, string | undefined>;

export const READY_LINE = "navvied-ready";
export const ALREADY_RUNNING_EXIT = 75;
const START_WAIT_MS = 20_000;
export const PROBE_WAIT_MS = 2_000;
export const OLDER_ENGINE_BUSY = "navvied was updated, but its engine is still working on the version before. Try again when that work is done.";

export interface ReachOptions {
  command?: readonly string[];
  waitMs?: number;
}

export async function engineAnswers(record: EngineRecord, signal: AbortSignal = AbortSignal.timeout(PROBE_WAIT_MS)): Promise<boolean> {
  try {
    const answer = await fetch(`http://127.0.0.1:${record.port}/api/info`, { headers: { authorization: `Bearer ${record.token}` }, signal });
    await answer.arrayBuffer();
    return answer.ok;
  } catch { return false; }
}

export function isOlder(version: string, than: string): boolean {
  const parts = (v: string): number[] => v.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const [a, b] = [parts(version), parts(than)];
  const at = b.findIndex((n, i) => n !== (a[i] ?? 0));
  return at >= 0 && (a[at] ?? 0) < b[at]!;
}

async function handOver(record: EngineRecord): Promise<"gone" | "in-use"> {
  const said = await askToStop(record, { whenIdle: true, waitSeconds: MOST_STOP_WAIT_S, listenMs: PROBE_WAIT_MS });
  if (said === "running") { await untilGone(record.pid); return "gone"; }
  if (record.protocol !== PROTOCOL_VERSION) throw new Error(OLDER_ENGINE_BUSY);
  return "in-use";
}

async function runningEngine(env: Env): Promise<EngineRecord | undefined> {
  const record = readEngineRecord(env);
  return record && (await engineAnswers(record)) ? record : undefined;
}

export const engineRuns = async (env: Env): Promise<boolean> => (await runningEngine(env)) !== undefined;

export async function reachEngine(env: Env, options: ReachOptions = {}): Promise<EngineRecord> {
  const found = await runningEngine(env);
  const record = found ?? await startedEngine(env, options);
  if (!isOlder(record.version, VERSION)) return record;
  return (await handOver(record)) === "in-use" ? record : startedEngine(env, options);
}

async function startedEngine(env: Env, options: ReachOptions): Promise<EngineRecord> {
  const waitMs = options.waitMs ?? START_WAIT_MS;
  const deadline = AbortSignal.timeout(waitMs);
  const owned = Promise.withResolvers<void>();
  const registered = registeredAndAnswering(env, deadline, owned.promise);
  const failed = startDetached(env, options.command ?? [...selfArgv(), "engine"], owned.resolve);
  const record = await Promise.race([registered, failed]);
  if (record) return record;
  throw new Error(`navvied's engine did not answer within ${Math.round(waitMs / 1000)} s. Its log is ${engineLogPath(env)}.`);
}

function registeredAndAnswering(env: Env, deadline: AbortSignal, ownedElsewhere: Promise<void>): Promise<EngineRecord | undefined> {
  const folder = dirname(enginePath(env));
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  return new Promise((resolve) => {
    let looking = false, again = false, patient = false, over = false;
    let probe: { said: string; stop: AbortController } | undefined;
    const said = (record: EngineRecord | undefined): string => JSON.stringify(record ?? null);
    const watcher = watch(folder, () => { void look(); });
    const end = (record: EngineRecord | undefined): void => { over = true; probe?.stop.abort(); watcher.close(); resolve(record); };
    const answers = (record: EngineRecord): Promise<boolean> => {
      const stop = new AbortController();
      probe = { said: said(record), stop };
      return engineAnswers(record, AbortSignal.any(patient ? [stop.signal, deadline] : [stop.signal, deadline, AbortSignal.timeout(PROBE_WAIT_MS)]));
    };
    const look = async (): Promise<void> => {
      if (looking) {
        again = true;
        if (probe && probe.said !== said(readEngineRecord(env))) probe.stop.abort();
        return;
      }
      looking = true;
      do {
        again = false;
        const record = readEngineRecord(env);
        if (record && await answers(record)) { end(record); return; }
      } while (again && !over);
      looking = false;
    };
    deadline.addEventListener("abort", () => end(undefined), { once: true });
    void ownedElsewhere.then(() => { patient = true; return look(); });
    void look();
  });
}

const set = (env: Env): Record<string, string> => Object.fromEntries(Object.entries(env).flatMap(([name, value]) => (value === undefined ? [] : [[name, value]])));

function startDetached(env: Env, command: readonly string[], ownedElsewhere: () => void): Promise<never> {
  const [program, ...args] = command;
  const log = openSync(engineLogPath(env), "a", 0o600);
  const child = spawn(program!, args, { cwd: homedir(), detached: true, stdio: ["ignore", "ignore", log], env: ChildEnv.forNavvied().with(set(env)), windowsHide: true });
  closeSync(log);
  child.unref();
  return new Promise<never>((_, reject) => {
    child.once("error", (error) => reject(new Error(`navvied's engine could not be started: ${error.message}`)));
    child.once("exit", (code) => {
      if (code === ALREADY_RUNNING_EXIT) ownedElsewhere();
      else reject(new Error(`navvied's engine stopped while starting (exit ${code}). Its log is ${engineLogPath(env)}.`));
    });
  });
}
