import type { PermMode } from "@navvied/protocol";
import { onlyLooks } from "./risk.ts";
import { programName, shellView } from "./shell-scan.ts";
import { FILE_WRITERS } from "./tools/changed.ts";
import { UNDO_TOOL } from "./tools/undo.ts";
import { agentsOnlyLook, agentsTool } from "./tools/agents.ts";
import { exitPlanMode } from "./tools/index.ts";
import type { Tool } from "./types.ts";

export type Situation = Parameters<NonNullable<Tool["offeredWhen"]>>[0];

export const offeredIn = (all: readonly Tool[], situation: Situation): Tool[] => all.filter((t) => t.offeredWhen?.(situation) ?? true);

export const inMode = (mode: PermMode, offered: readonly Tool[]): Tool[] => (mode === "plan" ? [...offered.filter((t) => t.readOnly || t.inPlan), exitPlanMode] : [...offered]);

export const toolsFor = (mode: PermMode, all: readonly Tool[], situation: Situation = { small: false, jobs: 0 }): Tool[] => inMode(mode, offeredIn(all, situation));

const EDITS: ReadonlySet<string> = new Set([...FILE_WRITERS, UNDO_TOOL]);
const FILE_COMMANDS = /^(mkdir|touch|mv|cp|rmdir|ln)$/;

export function needsApproval(mode: PermMode, tool: Pick<Tool, "name" | "readOnly">, args: Record<string, unknown> = {}): boolean {
  if (tool.name === "Remember" && args.action === "list") return false;
  if (tool.name === agentsTool.name && agentsOnlyLook(args)) return false;
  if (tool.readOnly || mode === "auto" || mode === "bypass" || mode === "plan") return false;
  if (tool.name === "Schedule" && (args.action === undefined || args.action === "list" || args.action === "runs")) return false;
  if (tool.name === "Bash" && typeof args.command === "string") {
    if (onlyLooks(args.command)) return false;
    if (mode === "edits") { const view = shellView(args.command); if (view.cmds.length && !view.found.length && view.cmds.every((c) => !c.sudo && FILE_COMMANDS.test(programName(c.words[0] ?? "")))) return false; }
    return true;
  }
  if (mode === "edits" && EDITS.has(tool.name)) return false;
  return true;
}
