import { AGENT_PICTURE_MOST, EFFORTS, type AgentInfo, type AgentModelInfo, type AgentSaveCommand, type Effort } from "./types.ts";

export const AGENT_REPLY_WORDS = { answer: "Answers back", silent: "Works quietly" } as const;
export type AgentReplyChoice = keyof typeof AGENT_REPLY_WORDS;
export const AUTO_WORD = "Auto";
export const PICTURE_TOO_BIG = `A picture is at most ${AGENT_PICTURE_MOST / 1024} KB.`;
export const PICTURE_KIND = "A picture is a jpg, png, webp or gif.";

export interface AgentForm { name: string; soul: string; role: string; skills: string[]; team: string; leader: boolean; folder: string; reply: string; model: string; effort: Effort | ""; plan: boolean }

export const agentFormOf = (a?: AgentInfo): AgentForm => ({
  name: a?.name ?? "", soul: a?.soul ?? "", role: a?.role ?? "", skills: [...(a?.skills ?? [])], team: a?.team ?? "", leader: a?.leader === true, folder: a?.folder ?? "",
  reply: a?.reply ?? "answer", model: a?.model ?? "", effort: a?.effort ?? "", plan: a?.plan === true,
});

export const replyChoice = (reply: string): AgentReplyChoice => (reply === "silent" ? "silent" : "answer");

const given = <K extends string>(key: K, value: string): Partial<Record<K, string>> => (value.trim() ? ({ [key]: value.trim() } as Record<K, string>) : {});

export function agentSaveOf(f: AgentForm, was?: AgentInfo): AgentSaveCommand {
  const { id, on: _on, busy: _busy, reachable: _reachable, picture: _picture, name: _name, soul: _soul, role: _role, skills: _skills, team: _team, leader: _leader, folder: _folder, reply: _reply, model: _model, effort: _effort, plan: _plan, ...kept } = was ?? ({} as Partial<AgentInfo>);
  const team = f.team.trim();
  return {
    cmd: "agent.save", ...kept, ...(id ? { id } : {}), name: f.name.trim(), soul: f.soul.trim(), ...given("role", f.role), ...(f.skills.length ? { skills: [...f.skills] } : {}),
    ...(team ? { team, leader: f.leader } : {}), ...given("folder", f.folder), reply: f.reply, ...given("model", f.model),
    ...(f.effort ? { effort: f.effort } : {}), ...(f.plan ? { plan: true } : {}),
  };
}

export function modelChoices(models: readonly AgentModelInfo[], chosen: string): [string, string][] {
  const listed = models.map((m): [string, string] => [m.id, m.name]);
  return [["", AUTO_WORD], ...listed, ...(chosen && !listed.some(([id]) => id === chosen) ? [[chosen, chosen] as [string, string]] : [])];
}

const effortsOf = (models: readonly AgentModelInfo[], model: string): readonly Effort[] => (model ? models.find((m) => m.id === model)?.efforts ?? [] : EFFORTS);

export function effortChoices(models: readonly AgentModelInfo[], model: string, chosen: Effort | ""): Effort[] {
  const offered = effortsOf(models, model);
  return [...offered, ...(chosen && !offered.includes(chosen) ? [chosen] : [])];
}

export const withModel = (f: AgentForm, models: readonly AgentModelInfo[], model: string): AgentForm =>
  ({ ...f, model, effort: f.effort && effortsOf(models, model).includes(f.effort) ? f.effort : "" });
