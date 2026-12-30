import type { AgentDef } from "../agents.ts";
import type { Tool } from "../types.ts";
import { clip, outputBudget, str } from "./util.ts";

export const AGENT_TOOL_NAME = "Agent";

const BASE = "Give a task to a helper with the same tools; it reports back with file paths. It cannot see this conversation: describe the task fully. background: true returns at once, the answer comes later. to: tells an earlier helper more (helper1 is the first).";

export function agentTool(defs: readonly AgentDef[] = []): Tool {
  const names = defs.map((d) => d.name);
  const properties: Record<string, unknown> = { description: { type: "string" }, prompt: { type: "string" }, background: { type: "boolean" }, to: { type: "string" } };
  if (defs.length) properties.agent = { type: "string", enum: names };
  return {
    name: AGENT_TOOL_NAME,
    readOnly: true,
    givesWay: true,
    offeredWhen: ({ small }) => !small,
    description: defs.length ? `${BASE} Helpers defined by the user (name one in "agent" when its description fits the task): ${defs.map((d) => `${d.name}: ${d.description}`).join("; ")}.` : BASE,
    parameters: { type: "object", properties, required: ["prompt"] },
    title: (a) => `Ask a helper: ${str(a.description) || str(a.prompt).slice(0, 80)}`,
    async run(a, ctx) {
      const prompt = str(a.prompt).trim();
      if (!prompt) return 'Error: the task is empty: {"prompt": "Find where the retry logic lives and list the files"}';
      if (!ctx.helper) return "Error: helpers are not available here.";
      const chosen = str(a.agent).trim(), to = str(a.to).trim();
      if (chosen && !names.includes(chosen)) return `Error: there is no helper "${chosen}". Use one of: ${names.join(", ") || "none defined"}.`;
      return clip(await ctx.helper({ description: str(a.description), prompt, ...(chosen ? { agent: chosen } : {}), ...(a.background === true ? { background: true } : {}), ...(to ? { to } : {}) }, ctx.signal), outputBudget(ctx.window));
    },
  };
}

export const agent: Tool = agentTool();
