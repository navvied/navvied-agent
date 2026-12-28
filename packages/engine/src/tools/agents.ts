import { EFFORTS, TEAM_TASK_STATUSES, type Effort, type TeamTaskStatus } from "@navvied/protocol";
import { AGENT_ACTIONS, type AgentAct, type AgentRequest, type Tool } from "../types.ts";
import { str } from "./util.ts";

const SAID_AS: Readonly<Record<string, AgentAct>> = { send: "message", tell: "message", ask: "message", start: "wake", on: "wake", off: "stop", give: "assign", accept: "approve", reject: "refuse", deny: "refuse", list_tasks: "tasks", new: "add", claim: "take", done: "update", create: "spawn", hire: "spawn", join: "wait", dismiss: "close", fire: "close" };
const NEEDS_TO: ReadonlySet<AgentAct> = new Set(["message", "wake", "stop", "assign", "approve", "refuse", "spawn", "wait", "close"]);
const NEEDS_TEXT: ReadonlySet<AgentAct> = new Set(["message", "assign", "plan", "add", "spawn"]);
const NEEDS_TASK: ReadonlySet<AgentAct> = new Set(["take", "update"]);
const ONLY_LOOKS: ReadonlySet<AgentAct> = new Set(["list", "tasks", "wait"]);

const actionOf = (said: string): AgentAct | undefined => (AGENT_ACTIONS as readonly string[]).includes(said) ? (said as AgentAct) : SAID_AS[said];
const saidAction = (a: Record<string, unknown>): AgentAct | undefined => actionOf(str(a.action).toLowerCase() || "list");
export const agentsOnlyLook = (a: Record<string, unknown>): boolean => { const action = saidAction(a); return action !== undefined && ONLY_LOOKS.has(action); };
const numberOf = (v: unknown): number | undefined => { const n = typeof v === "number" ? v : Number.parseInt(str(v), 10); return Number.isInteger(n) && n > 0 ? n : undefined; };
const effortOf = (v: unknown): Effort | undefined => { const e = str(v).trim().toLowerCase(); return (EFFORTS as readonly string[]).includes(e) ? (e as Effort) : undefined; };
const statusOf = (v: unknown): TeamTaskStatus | undefined => { const s = str(v).trim().toLowerCase().replace(/[\s-]+/g, "_"); return (TEAM_TASK_STATUSES as readonly string[]).includes(s) ? (s as TeamTaskStatus) : undefined; };
const example = (action: AgentAct): string => JSON.stringify({ action, ...(NEEDS_TO.has(action) ? { to: "Mia" } : {}), ...(NEEDS_TASK.has(action) ? { task: 1 } : {}), ...(NEEDS_TEXT.has(action) ? { text: "Review the login page" } : {}) });
const missing = (action: AgentAct, r: AgentRequest): boolean => (NEEDS_TO.has(action) && !r.to) || (NEEDS_TEXT.has(action) && !r.text) || (NEEDS_TASK.has(action) && !r.task);

export const agentsTool: Tool = {
  name: "Agents",
  readOnly: false,
  offeredWhen: ({ small, colleagues }) => !small && colleagues === true,
  description: "Other agents (one per conversation) and your team. Your last words answer the sender. plan: to your leader, who approves/refuses it by id (team notes too). tasks/add/take/update: team task list. spawn/wait/close: a helper; model and effort optional.",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: [...AGENT_ACTIONS] },
      to: { type: "string", description: "agent or team" },
      text: { type: "string" },
      task: { type: "integer" },
      status: { type: "string" },
      after: { type: "array", items: { type: "integer" }, description: "add: blockers" },
      model: { type: "string" },
      effort: { type: "string" },
    },
  },
  fixArgs: (a) => ({ ...a, action: str(a.action).toLowerCase() || "list", to: a.to ?? a.agent ?? a.name ?? a.team ?? a.owner, text: a.text ?? a.message ?? a.subject ?? a.plan, task: a.task ?? a.id ?? a.number, after: a.after ?? a.blockedBy }),
  title: (a) => `${str(a.action) || "list"} ${str(a.to)}`.trim(),
  async run(a, ctx) {
    if (!ctx.colleagues) return "There are no other agents here. The person can add them on the Agents screen.";
    const action = saidAction(a);
    if (!action) return `Error: action is ${AGENT_ACTIONS.join(", ")}. Example: ${example("message")}`;
    const to = str(a.to).trim(), text = str(a.text).trim(), task = numberOf(a.task), after = Array.isArray(a.after) ? a.after.map(numberOf).filter((n): n is number => n !== undefined) : [];
    const status = a.status === undefined ? undefined : statusOf(a.status), effort = a.effort === undefined ? undefined : effortOf(a.effort), model = str(a.model).trim();
    if (a.status !== undefined && !status) return `Error: status is ${TEAM_TASK_STATUSES.slice(0, -1).join(", ")} or ${TEAM_TASK_STATUSES.at(-1)}.`;
    if (a.effort !== undefined && !effort) return `Error: effort is ${EFFORTS.slice(0, -1).join(", ")} or ${EFFORTS.at(-1)}.`;
    const request: AgentRequest = { action, ...(to ? { to } : {}), ...(text ? { text } : {}), ...(task ? { task } : {}), ...(status ? { status } : {}), ...(after.length ? { after } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(ctx.mode ? { mode: ctx.mode } : {}) };
    if (missing(action, request)) return `Error: ${action} needs more. Example: ${example(action)}`;
    return ctx.colleagues.act(request);
  },
};
