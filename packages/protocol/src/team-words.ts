import { awayAgentOf, type AgentAskInfo, type AgentInfo, type PromptFrom, TeamFeedLine, TeamInfo, TeamTaskInfo, TeamTaskStatus } from "./types.ts";

export const PERSON_SENDER = "you";
const FRAME = /^<agent-message from="([^"]*)"[^>]*>\n([\s\S]*)\n<\/agent-message>$/;

export const agentTurn = (text: string, from?: PromptFrom): { name?: string; text: string } => {
  const framed = FRAME.exec(text);
  const name = from?.name ?? framed?.[1];
  return { ...(name && name !== PERSON_SENDER ? { name } : {}), text: framed?.[2] ?? text };
};

const MENTION_AT_END = /(?:^|\s)@([\p{L}\p{N}_-]*)$/u;
export const mentionAt = (text: string): string | undefined => MENTION_AT_END.exec(text)?.[1];

export const teamScoped = <N extends { scope: string; team?: string }>(items: readonly N[], team: string): N[] => items.filter((n) => n.scope === "team" && n.team === team);

export const TASK_STATUS_WORDS: Readonly<Record<Exclude<TeamTaskStatus, "deleted">, string>> = { pending: "Pending", in_progress: "In progress", completed: "Completed" };

export const TEAM_MESSAGE_HINT = "Message the team, @name for one member";

export const AGENT_STATE_WORDS = { working: "Working", idle: "Idle", away: "Not reachable" } as const;

export const stopAllSaid = (stopped: number, unreachable: readonly string[]): string =>
  `${stopped ? `Stopped ${stopped} ${stopped === 1 ? "agent" : "agents"}.` : "No agent is on."}${unreachable.length ? ` ${AGENT_STATE_WORDS.away}: ${unreachable.join(", ")}.` : ""}`;

export const agentState = (a: Pick<AgentInfo, "busy" | "reachable">, reachable: boolean): string => AGENT_STATE_WORDS[!reachable || a.reachable === false ? "away" : a.busy ? "working" : "idle"];

export const waitingOn = (task: TeamTaskInfo, all: readonly TeamTaskInfo[]): string => {
  const open = task.blockedBy.flatMap((id) => all.filter((t) => t.id === id && (t.status === "pending" || t.status === "in_progress")).map((t) => t.number));
  return open.length ? `Waiting on ${open.join(", ")}` : "";
};

export const speakerName = (name: string): string => (name === PERSON_SENDER ? "You" : name);

export function feedSentence(line: TeamFeedLine, team: string): string {
  const from = speakerName(line.from), to = line.to === team ? "the team" : line.to;
  switch (line.kind) {
    case "message": return `${from} messaged ${to}`;
    case "task_assignment": return `${from} gave ${to} a task`;
    case "plan_approval_request": return `${from} asked ${to} to approve a plan`;
    case "plan_approval_response": return `${from} answered ${to}'s plan`;
    case "stop_request": return `${from} asked ${to} to stop`;
    case "stop_approved": return `${from} agreed to stop`;
    case "stop_refused": return `${from} refused to stop`;
    case "answer": return `${from} answered ${to}`;
    case "wake": return `${from} woke ${to}`;
    case "stop": return `${from} stopped ${to}`;
    case "memory": return `${from} suggested a team note`;
    case "task": return `${from}: ${line.text ?? ""}`;
  }
}

export const feedDetail = (line: TeamFeedLine): string => (line.kind === "task" ? "" : (line.text ?? "").slice(0, 200));

export const askSentence = (ask: AgentAskInfo): string => (ask.kind === "plan" ? `${ask.from} asks to approve a plan` : `${ask.from} asked ${ask.to} to stop`);
export const personMayAnswer = (ask: AgentAskInfo): boolean => ask.kind === "plan" || ask.to === PERSON_SENDER;

export function stoppable<A extends Pick<AgentInfo, "name" | "busy">>(feed: readonly TeamFeedLine[], members: readonly A[]): Map<TeamFeedLine, A> {
  const out = new Map<TeamFeedLine, A>(), left = new Set(members.filter((m) => m.busy));
  for (const line of [...feed].reverse()) {
    const agent = [...left].find((m) => m.name === line.to || m.name === line.from);
    if (agent) { out.set(line, agent); left.delete(agent); }
  }
  return out;
}

export interface CrewOf { id: string; items: readonly AgentInfo[]; teams: readonly TeamInfo[] }
export interface CrewMember { computer: string; agent: AgentInfo; slot: AgentInfo; unresolved?: true }
export interface CrewTeam { computer: string; name: string; members: CrewMember[] }

const inTeam = (c: CrewOf, team: string): AgentInfo[] => c.items.filter((a) => a.team === team);
const isMirror = (c: CrewOf, team: string, all: readonly CrewOf[]): boolean => inTeam(c, team).some((a) => {
  const at = a.leader ? awayAgentOf(a.id) : undefined;
  return at !== undefined && all.some((o) => o.id === at.computer && o.teams.some((t) => t.name === team));
});

function memberOf(home: string, slot: AgentInfo, team: string, all: readonly CrewOf[]): CrewMember {
  const at = awayAgentOf(slot.id);
  if (!at) return { computer: home, agent: slot, slot };
  const real = all.find((c) => c.id === at.computer)?.items.find((a) => a.id === at.id);
  if (!real) return { computer: at.computer, agent: slot, slot, unresolved: true };
  const { leader: _leader, ...agent } = real;
  return { computer: at.computer, agent: { ...agent, team, ...(slot.leader ? { leader: true } : {}) }, slot };
}

export function mergeCrews(all: readonly CrewOf[]): { teams: CrewTeam[]; loose: CrewMember[] } {
  const teams = all.flatMap((c) => c.teams.filter((t) => !isMirror(c, t.name, all)).map((t) => ({ computer: c.id, name: t.name, members: inTeam(c, t.name).map((a) => memberOf(c.id, a, t.name, all)) })));
  const listed = new Set(teams.flatMap((t) => t.members.map((m) => `${m.computer}:${m.agent.id}`)));
  for (const c of all) for (const t of c.teams.filter((x) => isMirror(c, x.name, all))) {
    const leads = inTeam(c, t.name).flatMap((a) => (a.leader ? awayAgentOf(a.id)?.computer ?? [] : []));
    const home = teams.find((x) => x.name === t.name && leads.includes(x.computer));
    home?.members.push(...inTeam(c, t.name).filter((a) => !awayAgentOf(a.id) && !listed.has(`${c.id}:${a.id}`)).map((a) => memberOf(c.id, a, t.name, all)));
  }
  return { teams, loose: all.flatMap((c) => c.items.filter((a) => !a.team && !awayAgentOf(a.id)).map((a) => ({ computer: c.id, agent: a, slot: a }))) };
}
