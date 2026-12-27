import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { personalFolder, pluginStatePath } from "../../cli/src/config.ts";
import { PluginState } from "../../cli/src/plugins.ts";
import { endEngineOf } from "../../cli/src/stop-engine.ts";
import { memoryPathsFor } from "../../cli/src/memory-ui.ts";
import { INSTRUCTION_FILE, LOCAL_INSTRUCTION_FILE, RULES_DIR } from "../../engine/src/instructions.ts";
import { noteItems, pendingNotes, type MemoryPaths } from "../../engine/src/memory.ts";
import { startMeter } from "./meter.ts";
import type { Behaviour, Mock } from "./mock.ts";
import { writeAtomically } from "../../engine/src/state-file.ts";
import { runTask, type TaskResult } from "./run.ts";
import type { Task } from "./task.ts";
import { CLI, agentWorld, option } from "./world.ts";

export const MODEL_USAGE = "--mock oracle|lazy, or --upstream <base address> [--upstream-key-file <file>] [--upstream-api chat|messages|responses] --max-tokens <n> --yes-spend [--at-once <n>] [--cli \"<command>\"]";

export interface Source { mock?: Behaviour; upstream?: string; key?: string; api?: string; maxTokens?: number; command: string[]; atOnce: number }

export function sourceOf(args: string[]): Source | string {
  const one = (name: string): string | undefined => option(args, name)[0];
  const command = one("cli")?.split(/\s+/) ?? [process.execPath, CLI];
  const atOnce = Math.max(1, Number(one("at-once") ?? 1) || 1);
  const mock = one("mock") as Behaviour | undefined;
  if (mock) return { mock, command, atOnce };
  const upstream = one("upstream") ?? (one("large-upstream") ? one("small-upstream") : undefined);
  if (!upstream) return "error: give --upstream or --mock";
  const maxTokens = Number(one("max-tokens")) || undefined;
  if (!maxTokens) return "error: a real model needs --max-tokens <n>";
  if (!args.includes("--yes-spend")) return `error: nothing was sent. A real model costs tokens, up to ${maxTokens.toLocaleString("en-US")} here: add --yes-spend to send.`;
  const keyFile = one("upstream-key-file"), api = one("upstream-api");
  return { upstream, command, atOnce, maxTokens, ...(api ? { api } : {}), ...(keyFile ? { key: readFileSync(resolve(keyFile), "utf8").trim() } : {}) };
}

export interface RunSetup {
  model: string;
  window: number;
  upstream?: string;
  memory?: boolean;
  helpers?: boolean;
  seed?: (dir: string, personal: string) => void;
  fromEarlier?: "memory" | "nothing";
  recall?: boolean;
  recordSaved?: boolean;
  commands?: boolean;
  collect?: (dir: string, personal: string) => void;
}

export interface Bench {
  run(task: Task, setup: RunSetup): Promise<TaskResult>;
  close(): void;
}

const RECALL_TOOL = "tool:session-search";
const MEMORY_TOOLS = ["tool:memory", RECALL_TOOL];
const NOTE_FILES = [join(".navvied", "memory.md"), join(".navvied", "local", "memory.md")];
const PROJECT_MEMORY_FOLDER = ".navvied";
const MEMORY_FILE = /^(computer-)?memory\./;

const INSTRUCTION_NAMES: ReadonlySet<string> = new Set([INSTRUCTION_FILE, LOCAL_INSTRUCTION_FILE]);
const RULES = RULES_DIR.replace(/\\/g, "/");
const isInstructionFile = (path: string): boolean => INSTRUCTION_NAMES.has(path.split("/").at(-1)!) || (path.startsWith(`${RULES}/`) && path.endsWith(".md"));
export const keptWithMemory = (path: string): boolean => { const parts = path.split("/"); return (parts.slice(0, -1).includes(PROJECT_MEMORY_FOLDER) && MEMORY_FILE.test(parts.at(-1)!)) || isInstructionFile(path); };
const NOTE_PLACES = ["project", "local", "user", "computer"] as const;
const WAITING = "waiting: ";
export function notesByPlace(paths: MemoryPaths): Record<string, string[]> {
  const waiting = pendingNotes(paths);
  return Object.fromEntries(NOTE_PLACES.map((scope) => [scope, [...noteItems(paths, scope).map((n) => n.body), ...waiting.filter((p) => p.scope === scope).map((p) => `${WAITING}${p.text}`)]]));
}
const isPersonalMemory = (personal: string) => (path: string): boolean => { const parts = path.split("/"); return parts.length === personal.split("/").length + 1 && path.startsWith(`${personal}/`) && (MEMORY_FILE.test(parts.at(-1)!) || parts.at(-1) === INSTRUCTION_FILE); };
const keeps = (fromEarlier: NonNullable<RunSetup["fromEarlier"]>, rule: (path: string) => boolean) => (path: string): boolean => fromEarlier === "memory" && rule(path);

export function openBench(source: Source, mock?: Mock): Bench {
  const meters = new Map<string, ReturnType<typeof startMeter>>();
  const meterFor = (upstream: string): ReturnType<typeof startMeter> => {
    let meter = meters.get(upstream);
    if (!meter) meters.set(upstream, meter = startMeter(upstream, { atOnce: source.atOnce, ...(source.maxTokens ? { maxTokens: source.maxTokens } : {}) }));
    return meter;
  };
  return {
    async run(task, setup) {
      const home = mkdtempSync(join(tmpdir(), "navvied-eval-home-"));
      const world = agentWorld(home, mock ? "scripted" : setup.model, setup.window, source.key, source.api);
      try {
        const configDir = join(home, "navvied");
        mkdirSync(configDir, { recursive: true });
        const switches = new PluginState(pluginStatePath(world));
        if (setup.helpers === false) switches.set("tool:helpers", false);
        if (setup.recall === false) switches.set(RECALL_TOOL, false);
        if (setup.memory === false) {
          for (const tool of MEMORY_TOOLS) switches.set(tool, false);
          writeAtomically(join(configDir, "config.json"), JSON.stringify({ models: {}, guestModels: false, memory: { extract: "off" } }), { mode: 0o600, durable: false });
        }
        if (process.env.NAVVIED_CONFIG) world.NAVVIED_CONFIG = join(configDir, "config.json");
        const personal = personalFolder(world);
        const meter = meterFor(mock?.url ?? setup.upstream ?? source.upstream!);
        const seed = (dir: string): void => {
          setup.seed?.(dir, personal);
          if (setup.memory === false) for (const file of NOTE_FILES) rmSync(join(dir, file), { force: true });
        };
        const result = await runTask(task, { command: source.command, label: setup.model, env: world, meter, key: source.key ?? "none", seed, agentEnv: (base) => ({ NAVVIED_BASE_URL: base }), ...(setup.fromEarlier ? { freshAfterEarlier: { project: keeps(setup.fromEarlier, keptWithMemory), home: { root: home, keeps: keeps(setup.fromEarlier, isPersonalMemory(relative(home, personal).replace(/\\/g, "/"))) } } } : {}), ...(setup.fromEarlier || setup.recordSaved ? { savedBy: (dir: string) => notesByPlace(memoryPathsFor(dir, personal)) } : {}), ...(setup.collect ? { collect: (dir: string) => setup.collect!(dir, personal) } : {}), ...(setup.commands ? { commands: true } : {}) });
        if (meter.exhausted()) throw new Error(`the limit of ${source.maxTokens?.toLocaleString("en-US")} tokens was reached`);
        return result;
      } finally {
        await endEngineOf(world);
        rmSync(home, { recursive: true, force: true });
      }
    },
    close: () => { for (const meter of meters.values()) meter.stop(); mock?.stop(); },
  };
}
