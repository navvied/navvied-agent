import { EFFORTS, TEAM_TASK_STATUSES, type Effort, type TeamTaskStatus } from "@navvied/protocol";
import { realpathSync, statSync } from "node:fs";
import { isSecretPath } from "../secret-stores.ts";
import { AGENT_ACTIONS, type AgentAct, type AgentRequest, type Tool, type ToolContext } from "../types.ts";
import { place, str } from "./util.ts";

const MOST_FILE_BYTES = 15_000_000;

const SAID_AS: Readonly<Record<string, AgentAct>> = { send: "message", tell: "message", ask: "message", start: "wake", on: "wake", off: "stop", give: "assign", accept: "approve", reject: "refuse", deny: "refuse", list_tasks: "tasks", new: "add", claim: "take", done: "update", create: "spawn", hire: "spawn", dismiss: "close", fire: "close", reply: "answer", respond: "answer", inform: "note", notify: "note", fyi: "note", unsend: "withdraw", takeback: "withdraw", take_back: "withdraw", recall: "withdraw" };
const NEEDS_TO: ReadonlySet<AgentAct> = new Set(["message", "wake", "stop", "assign", "approve", "refuse", "spawn", "close", "answer", "note", "withdraw", "watch"]);
const NEEDS_TEXT: ReadonlySet<AgentAct> = new Set(["message", "assign", "plan", "add", "spawn", "answer", "note"]);
const NEEDS_TASK: ReadonlySet<AgentAct> = new Set(["take", "update"]);
const ONLY_LOOKS: ReadonlySet<AgentAct> = new Set(["list", "tasks"]);
const WAIT_WORDS: ReadonlySet<string> = new Set(["wait", "join", "sleep", "poll"]);

const actionOf = (said: string): AgentAct | undefined => (AGENT_ACTIONS as readonly string[]).includes(said) ? (said as AgentAct) : SAID_AS[said];
const saidWord = (a: Record<string, unknown>): string => str(a.action).toLowerCase() || "list";
const saidAction = (a: Record<string, unknown>): AgentAct | undefined => actionOf(saidWord(a));
export const agentsOnlyLook = (a: Record<string, unknown>): boolean => { const action = saidAction(a); return WAIT_WORDS.has(saidWord(a)) || (action !== undefined && ONLY_LOOKS.has(action)); };
const numberOf = (v: unknown): number | undefined => { const n = typeof v === "number" ? v : Number.parseInt(str(v), 10); return Number.isInteger(n) && n > 0 ? n : undefined; };
const effortOf = (v: unknown): Effort | undefined => { const e = str(v).trim().toLowerCase(); return (EFFORTS as readonly string[]).includes(e) ? (e as Effort) : undefined; };
const statusOf = (v: unknown): TeamTaskStatus | undefined => { const s = str(v).trim().toLowerCase().replace(/[\s-]+/g, "_"); return (TEAM_TASK_STATUSES as readonly string[]).includes(s) ? (s as TeamTaskStatus) : undefined; };
const named = (to: unknown): unknown => (Array.isArray(to) ? to.map((one) => str(one)).join(", ") : to);
const filesNamed = (files: unknown): string[] => (Array.isArray(files) ? files : [files]).map((path) => str(path).trim()).filter(Boolean);
function filesToSend(files: readonly string[], ctx: ToolContext): string[] | string {
  const paths: string[] = [];
  for (const file of files) {
    const path = place(ctx, file), found = statSync(path, { throwIfNoEntry: false });
    if (!found?.isFile()) return `Error: ${path} is not a file, so nothing was sent.`;
    if (isSecretPath(realpathSync(path))) return `Error: ${path} holds secrets and is not sent to another agent. Nothing was sent.`;
    if (found.size > MOST_FILE_BYTES) return `Error: ${path} is larger than 15 MB, so nothing was sent. Say where it is instead.`;
    paths.push(path);
  }
  return paths;
}
const example = (action: AgentAct): string => JSON.stringify({ action, ...(NEEDS_TO.has(action) ? { to: "Mia" } : {}), ...(NEEDS_TASK.has(action) ? { task: 1 } : {}), ...(NEEDS_TEXT.has(action) ? { text: "Review the login page" } : {}) });
const missing = (action: AgentAct, r: AgentRequest): boolean => (NEEDS_TO.has(action) && !r.to) || (NEEDS_TEXT.has(action) && !r.text) || (NEEDS_TASK.has(action) && !r.task);

const QUESTION_WENT_OUT = /^Sent to |\bhas (?:task \d+|the task)\b/;
const ASKS: ReadonlySet<AgentAct> = new Set(["message", "wake", "assign", "spawn"]);
const SAYS_SO_ITSELF = "by itself";
export const ANSWER_COMES_BACK = "The answer comes back to this conversation by itself as a new message: end your turn instead of waiting for it.";

export const agentsTool: Tool = {
  name: "Agents",
  readOnly: false,
  offeredWhen: ({ small, colleagues }) => !small && colleagues === true,
  description: "Other agents (one per conversation), your team. message, to one, several or a team: the answer comes back by itself; a question to the one who asked you keeps its request open. answer: ends its request now. note: needs no answer. withdraw: takes back what you asked. watch: told once it is free. plan: to your leader, who approves/refuses it by id (team notes too). tasks/add/take/update: team task list. spawn/close: a helper; model, effort optional.",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: [...AGENT_ACTIONS] },
      to: { type: "string" },
      text: { type: "string" },
      task: { type: "integer" },
      status: { type: "string" },
      after: { type: "array", items: { type: "integer" }, description: "add: blockers" },
      model: { type: "string" },
      effort: { type: "string" },
      files: { type: "array", items: { type: "string" }, description: "message: paths" },
    },
  },
  fixArgs: (a) => ({ ...a, action: str(a.action).toLowerCase() || "list", to: named(a.to) ?? a.agent ?? a.name ?? a.team ?? a.owner, text: a.text ?? a.message ?? a.subject ?? a.plan, task: a.task ?? a.id ?? a.number, after: a.after ?? a.blockedBy }),
  title: (a) => `${str(a.action) || "list"} ${str(a.to)}`.trim(),
  async run(a, ctx) {
    if (!ctx.colleagues) return "There are no other agents here. The person can add them on the Agents screen.";
    if (WAIT_WORDS.has(saidWord(a))) return ANSWER_COMES_BACK;
    const action = saidAction(a);
    if (!action) return `Error: action is ${AGENT_ACTIONS.join(", ")}. Example: ${example("message")}`;
    const to = str(a.to).trim(), text = str(a.text).trim(), task = numberOf(a.task), after = Array.isArray(a.after) ? a.after.map(numberOf).filter((n): n is number => n !== undefined) : [];
    const status = a.status === undefined ? undefined : statusOf(a.status), effort = a.effort === undefined ? undefined : effortOf(a.effort), model = str(a.model).trim();
    if (a.status !== undefined && !status) return `Error: status is ${TEAM_TASK_STATUSES.slice(0, -1).join(", ")} or ${TEAM_TASK_STATUSES.at(-1)}.`;
    if (a.effort !== undefined && !effort) return `Error: effort is ${EFFORTS.slice(0, -1).join(", ")} or ${EFFORTS.at(-1)}.`;
    const files = filesNamed(a.files), sent = files.length ? filesToSend(files, ctx) : [];
    if (typeof sent === "string") return sent;
    const request: AgentRequest = { action, ...(to ? { to } : {}), ...(text ? { text } : {}), ...(task ? { task } : {}), ...(status ? { status } : {}), ...(after.length ? { after } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(sent.length ? { files: sent } : {}), ...(ctx.mode ? { mode: ctx.mode } : {}) };
    if (missing(action, request)) return `Error: ${action} needs more. Example: ${example(action)}`;
    const said = await ctx.colleagues.act(request);
    return ASKS.has(action) && text && QUESTION_WENT_OUT.test(said) && !said.includes(SAYS_SO_ITSELF) ? `${said} ${ANSWER_COMES_BACK}` : said;
  },
};
