import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { endEngineOf } from "./stop-engine.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMPARE_WAITS, ChildEnv, compareBudgetMs, isPrivateHost, type Billing, killTree, spawn, usesProcessGroups, writeAtomically, type CompareChange, type CompareHold, type Comparison, type Revision } from "@navvied/engine";

export const COMPARING_ENV = "NAVVIED_COMPARING";
export const WITHIN_FOLDER_ENV = "NAVVIED_WITHIN_FOLDER";
export const COMPARE_KEY_ENV = "NAVVIED_COMPARE_KEY";
export const COMPARE_SUBCOMMAND = "compare-versions";
export const PROGRAM_BRAIN = "program";
const TEMP_VARIABLES = ["TMPDIR", "TMP", "TEMP"];
const GROUP_GONE_TRIES = 100;
const GROUP_GONE_STEP_MS = 20;

export interface Origin { sandboxed: boolean; hostedSession: boolean; included: boolean; startedByNavvied: boolean; baseUrl?: string; key: boolean; personKey: boolean; proxied: boolean }
export interface Brain { baseUrl: string; model: string; window: number; api?: string; key?: string; free: boolean }
export interface Comparing { command: string[]; env: Record<string, string>; free: boolean; custom?: true }
export type CompareWay = Comparing | { held: string };
export type CompareSetting = readonly string[] | false | { command: readonly string[]; free?: boolean } | undefined;

const hostOf = (baseUrl: string | undefined): string | undefined => { try { return baseUrl ? new URL(baseUrl).hostname : undefined; } catch { return undefined; } };

export function freeByOrigin(o: Origin): boolean {
  if (o.included || (o.sandboxed && o.hostedSession && !o.personKey)) return true;
  const host = hostOf(o.baseUrl);
  return o.startedByNavvied && !o.key && !o.proxied && host !== undefined && isPrivateHost(host);
}

export interface Plan { signIn: boolean; freeCatalog: boolean }

export function billingOf(o: Origin, plan: Plan): Billing {
  if (o.included || plan.freeCatalog || (o.sandboxed && o.hostedSession && !o.personKey)) return "capped";
  return freeByOrigin(o) || plan.signIn ? "free" : "metered";
}

export function comparisonFor(configured: CompareSetting, brain: Brain | typeof PROGRAM_BRAIN | undefined, env: Record<string, string | undefined>, self: readonly string[]): CompareWay {
  if (env[COMPARING_ENV]) return { held: COMPARE_WAITS.nested };
  if (configured === false) return { held: COMPARE_WAITS.off };
  if (Array.isArray(configured)) return { command: [...configured], env: {}, free: false, custom: true };
  if (configured && "command" in configured) return { command: [...configured.command], env: {}, free: configured.free === true, custom: true };
  if (brain === PROGRAM_BRAIN) return { held: COMPARE_WAITS.program };
  if (!brain?.baseUrl) return { held: COMPARE_WAITS.none };
  return { command: [...self, COMPARE_SUBCOMMAND, "--upstream", brain.baseUrl, "--upstream-model", brain.model, "--upstream-window", String(brain.window), ...(brain.api ? ["--upstream-api", brain.api] : [])], env: brain.key ? { [COMPARE_KEY_ENV]: brain.key } : {}, free: brain.free };
}

export const holdOf = (way: CompareWay): CompareHold | undefined => ("held" in way ? { reason: way.held } : way.free ? undefined : { asks: true, ...(way.custom ? { custom: true as const } : {}) });

const isCount = (v: unknown): boolean => v === undefined || (typeof v === "number" && Number.isFinite(v) && v >= 0);
const isScore = (v: unknown): boolean => {
  const s = (v ?? {}) as Record<string, unknown>;
  return typeof v === "object" && v !== null && Number.isInteger(s.solved) && Number.isInteger(s.total) && isCount(s.steps) && isCount(s.tokens);
};
const isComparison = (v: unknown): v is Comparison => {
  const j = (v ?? {}) as Partial<Comparison>;
  return (j.keep === "new" || j.keep === "old") && typeof j.why === "string" && isScore(j.before) && isScore(j.after) && (j.repeats === undefined || Number.isInteger(j.repeats)) && (j.tasks === undefined || (Array.isArray(j.tasks) && j.tasks.every((t) => typeof t === "string")));
};

function layOut(dir: string, files: Record<string, string>): void {
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeAtomically(join(dir, name), text, { durable: false });
}

async function endEnginesUnder(temp: string): Promise<void> {
  const homes = existsSync(temp) ? readdirSync(temp, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(temp, e.name)) : [];
  for (const home of homes) await endEngineOf({ HOME: home, USERPROFILE: home, XDG_STATE_HOME: home, XDG_CONFIG_HOME: home });
}

async function untilGroupGone(pid: number | undefined): Promise<void> {
  if (pid === undefined || !usesProcessGroups()) return;
  for (let i = 0; i < GROUP_GONE_TRIES; i++) {
    try { process.kill(-pid, 0); } catch { return; }
    await Bun.sleep(GROUP_GONE_STEP_MS);
  }
}

export function commandCompare(command: readonly string[], env: Record<string, string | undefined>, added: Readonly<Record<string, string>> = {}, budgetMs: (revision: Revision) => number = compareBudgetMs): CompareChange {
  return async (revision, signal) => {
    const dir = mkdtempSync(join(tmpdir(), "navvied-compare-"));
    const temp = join(dir, "temp");
    let child: ReturnType<typeof spawn> | undefined;
    const stop = (): void => { if (child) killTree(child); };
    const budget = budgetMs(revision);
    let late = false;
    const timer = setTimeout(() => { late = true; stop(); }, budget);
    signal.addEventListener("abort", stop, { once: true });
    try {
      const [old, fresh, out] = [join(dir, "old"), join(dir, "new"), join(dir, "verdict.json")];
      layOut(old, revision.before);
      layOut(fresh, revision.after);
      mkdirSync(temp, { recursive: true });
      const [program, ...rest] = command;
      child = spawn(program!, [...rest, "--kind", revision.kind, "--name", revision.name, "--old", old, "--new", fresh, "--out", out, ...(revision.project ? ["--project", revision.project] : [])], { env: ChildEnv.scrubbed(env).with({ ...added, [COMPARING_ENV]: "1", ...Object.fromEntries(TEMP_VARIABLES.map((name) => [name, temp])) }), detached: usesProcessGroups(), windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
      if (signal.aborted) stop();
      const running = child;
      const said: string[] = [];
      running.stderr?.on("data", (chunk: Buffer) => { said.push(chunk.toString()); });
      const code = await new Promise<number | null>((done) => { running.once("close", (c) => done(c)); running.once("error", () => done(null)); });
      if (signal.aborted) throw new Error("the comparison was stopped");
      if (late) throw new Error(`the comparison took longer than its ${Math.round(budget / 60_000)} minutes`);
      if (code !== 0) throw new Error(said.join("").trim().split("\n").at(-1) || `the comparison ended with ${code}`);
      let verdict: unknown;
      try { verdict = JSON.parse(readFileSync(out, "utf8")); } catch { verdict = undefined; }
      if (!isComparison(verdict)) throw new Error("the comparison gave no verdict");
      return verdict;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      stop();
      await untilGroupGone(child?.pid);
      await endEnginesUnder(temp);
      rmSync(dir, { recursive: true, force: true });
    }
  };
}
