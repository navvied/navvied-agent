import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMPARE_MOST_TOKENS, COMPARE_REPEATS, type Comparison, type Revision } from "../../engine/src/change-compare.ts";
import { writeAtomically } from "../../engine/src/state-file.ts";
import { COMPARE_KEY_ENV } from "../../cli/src/compare-command.ts";
import { openBench } from "./bench.ts";
import { examplesOf, expectationMet, materialize, type Example } from "./builtin.ts";
import { compareOn, versionAt } from "./revision.ts";
import { option } from "./world.ts";

export interface Model { baseUrl: string; model: string; window: number; api?: string; key?: string }

export async function compareBuiltin(revision: Revision, brain: Model, self: string[]): Promise<Comparison> {
  const root = mkdtempSync(join(tmpdir(), "navvied-compare-tasks-"));
  try {
    const tasks = materialize(examplesOf(revision), root, self);
    const bench = openBench({ upstream: brain.baseUrl, command: self, atOnce: 1, maxTokens: COMPARE_MOST_TOKENS, ...(brain.key ? { key: brain.key } : {}), ...(brain.api ? { api: brain.api } : {}) });
    try { return await compareOn(bench, revision, tasks, { model: brain.model, window: brain.window }, COMPARE_REPEATS); } finally { bench.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export async function compareVersionsCommand(args: string[], self: string[]): Promise<number> {
  const one = (name: string): string | undefined => option(args, name)[0];
  const kind = one("kind"), name = one("name"), fresh = one("new"), out = one("out"), baseUrl = one("upstream"), model = one("upstream-model"), project = one("project");
  if ((kind !== "skill" && kind !== "lesson") || !name || /[/\\]|^\./.test(name) || !fresh || !out || !baseUrl || !model) { process.stderr.write("error: compare-versions needs --kind, --name, --new, --out, --upstream and --upstream-model\n"); return 2; }
  const key = process.env[COMPARE_KEY_ENV], api = one("upstream-api");
  delete process.env[COMPARE_KEY_ENV];
  try {
    const comparison = await compareBuiltin({ kind, name, before: versionAt(one("old"), kind), after: versionAt(fresh, kind), ...(project ? { project } : {}) }, { baseUrl, model, window: Number(one("upstream-window")), ...(api ? { api } : {}), ...(key ? { key } : {}) }, self);
    writeAtomically(out, JSON.stringify(comparison), { durable: false });
    return 0;
  } catch (e) {
    process.stderr.write(`error: ${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
}

export function compareCheckCommand(encoded: string | undefined, dir: string = process.cwd()): number {
  let wanted: Pick<Example, "expect">;
  try { wanted = JSON.parse(Buffer.from(encoded ?? "", "base64").toString("utf8")) as Pick<Example, "expect">; } catch { return 2; }
  return expectationMet(wanted, dir) ? 0 : 1;
}
