import { dirname, join } from "node:path";
import { pluginStatePath } from "../../cli/src/config.ts";
import { PluginState } from "../../cli/src/plugins.ts";

const HERE = dirname(import.meta.path);
export const TASKS = join(HERE, "../tasks");
export const NEWBIE_TASKS = join(HERE, "../newbie-tasks");
export const CLI = join(HERE, "../../cli/src/main.ts");

export function option(args: string[], name: string): string[] {
  const out: string[] = [];
  args.forEach((a, i) => { if (a === `--${name}` && args[i + 1]) out.push(args[i + 1]!); else if (a.startsWith(`--${name}=`)) out.push(a.slice(name.length + 3)); });
  return out;
}

export const agentWorld = (home: string, model: string, window: number, key?: string, api?: string): Record<string, string> => ({ HOME: home, XDG_STATE_HOME: home, XDG_CONFIG_HOME: home, NAVVIED_MODEL: model, NAVVIED_WINDOW: String(window), ...(key ? { NAVVIED_API_KEY: key } : {}), ...(api ? { NAVVIED_API: api } : {}) });

export function codeTool(world: Record<string, string>, on: boolean, always = false): void {
  if (always) world.NAVVIED_CODE_OFFER = "always"; else delete world.NAVVIED_CODE_OFFER;
  const state = new PluginState(pluginStatePath(world));
  if (on) state.set("tool:code", true); else state.forget("tool:code");
}

export const LESSONS = join(HERE, "../lessons");
