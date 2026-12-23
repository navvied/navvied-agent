import type { Tool } from "../types.ts";
import { str } from "./util.ts";

const ACTIONS = ["list", "message", "wake", "stop", "assign"] as const;
type Action = (typeof ACTIONS)[number];
const SAID_AS: Readonly<Record<string, Action>> = { send: "message", tell: "message", ask: "message", start: "wake", on: "wake", off: "stop", give: "assign", task: "assign" };
const NEEDS_TEXT: ReadonlySet<Action> = new Set(["message", "assign"]);

const actionOf = (said: string): Action | undefined => (ACTIONS as readonly string[]).includes(said) ? (said as Action) : SAID_AS[said];
const example = (action: Action): string => `{"action":"${action}","to":"Mia"${NEEDS_TEXT.has(action) ? ',"text":"Review the login page"' : ""}}`;

export const agentsTool: Tool = {
  name: "Agents",
  readOnly: false,
  offeredWhen: ({ small, colleagues }) => !small && colleagues === true,
  description: "Work with the other named agents: list them, message one or a team, wake or stop one, or assign a task (a leader to its team).",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: [...ACTIONS] },
      to: { type: "string", description: "an agent's name, or a team's for message" },
      text: { type: "string", description: "message and assign: what to say or do" },
    },
  },
  fixArgs: (a) => ({ ...a, action: str(a.action).toLowerCase() || "list", to: a.to ?? a.agent ?? a.name ?? a.team, text: a.text ?? a.message ?? a.task }),
  title: (a) => `${str(a.action) || "list"} ${str(a.to)}`.trim(),
  async run(a, ctx) {
    if (!ctx.colleagues) return "There are no other agents here. The person can add them on the Agents screen.";
    const action = actionOf(str(a.action).toLowerCase() || "list");
    if (!action) return `Error: action is list, message, wake, stop or assign. Example: ${example("message")}`;
    if (action === "list") return ctx.colleagues.list();
    const to = str(a.to).trim(), text = str(a.text).trim();
    if (!to || (NEEDS_TEXT.has(action) && !text)) return `Error: ${action} needs ${NEEDS_TEXT.has(action) ? "to and text" : "to"}. Example: ${example(action)}`;
    return action === "message" ? ctx.colleagues.message(to, text) : action === "assign" ? ctx.colleagues.assign(to, text) : ctx.colleagues[action](to);
  },
};
