import { parseLenient } from "./lenient-json.ts";
import type { Tool, ToolCall } from "./types.ts";

function besideOthers(call: ToolCall, tool: Tool | undefined): "looks" | "works" | undefined {
  if (!tool || tool.readOnly) return tool && "looks";
  const args = tool.beside && parseLenient(call.arguments);
  return args ? tool.beside!(tool.fixArgs ? tool.fixArgs(args) : args) : undefined;
}

const toolOf = (call: ToolCall, tools: readonly Tool[]): Tool | undefined => tools.find((t) => t.name === call.name);

export const mayRunBeside = (call: ToolCall, tools: readonly Tool[]): boolean => besideOthers(call, toolOf(call, tools)) !== undefined;

export function mayStartEarly(call: ToolCall, tools: readonly Tool[]): boolean {
  const tool = toolOf(call, tools);
  return !tool?.givesWay && !tool?.keepsState && besideOthers(call, tool) === "looks";
}

export function sideBySide(calls: readonly ToolCall[], beside: (call: ToolCall) => boolean): ToolCall[][] {
  const groups: ToolCall[][] = [];
  let open = false;
  for (const call of calls) {
    const joins = beside(call);
    if (joins && open) groups.at(-1)!.push(call);
    else groups.push([call]);
    open = joins;
  }
  return groups;
}
