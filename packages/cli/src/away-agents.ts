import type { AgentInfo } from "@navvied/protocol";
import type { AccountComputer } from "./account-client.ts";
import { NOT_REACHABLE_SAID, WAIT_MOST_MS, type Away, type AwayAgent, type AwayComputer, type AwaySaid } from "./agent-desk.ts";
import type { Talk } from "./relay-client.ts";

export const AGENTS_ASK_MS = 8000;
const UNKNOWN_ACTION = /^agent\.remote\.action must be /;
const olderSaid = (computer: string): string => `${computer} has an older navvied that cannot do this. Update navvied on ${computer}.`;
const WAIT_TALK_MS = WAIT_MOST_MS + AGENTS_ASK_MS;

export interface AwayParts {
  computers(): Promise<AccountComputer[]>;
  here(): string | undefined;
  talk(computer: string, send: object[], until: Talk["until"], timeoutMs?: number): Promise<{ ok: boolean; msg?: string }>;
}

const agentOf = (a: AgentInfo): AwayAgent => ({ id: a.id, name: a.name, on: a.on, busy: a.busy, ...(a.team ? { team: a.team } : {}) });

export function awayAgents(p: AwayParts): Away {
  const all = (): Promise<AccountComputer[]> => p.computers().catch((): AccountComputer[] => []);
  const listOf = async (c: AccountComputer): Promise<AwayComputer> => {
    let items: AwayAgent[] | undefined;
    const got = await p.talk(c.id, [{ cmd: "agents.list" }], (e) => {
      if (e.ev !== "agents" || !Array.isArray(e.items)) return undefined;
      items = (e.items as AgentInfo[]).map(agentOf);
      return { ok: true };
    });
    return { id: c.id, name: c.name, reachable: got.ok && items !== undefined, items: items ?? [] };
  };
  const ask = async (computer: string, command: object, timeoutMs?: number): Promise<AwaySaid> => {
    const target = (await all()).find((c) => c.id === computer)?.name ?? "That computer";
    let said = "", report: string | undefined, refusal: string | undefined;
    const got = await p.talk(computer, [command], (e) => {
      if (typeof e.msg !== "string") return undefined;
      if (e.ev === "notice") { said = e.msg; report = typeof e.report === "string" ? e.report : undefined; return { ok: true }; }
      if (e.ev !== "error") return undefined;
      refusal = UNKNOWN_ACTION.test(e.msg) ? olderSaid(target) : e.msg;
      return { ok: false, msg: refusal };
    }, timeoutMs);
    if (got.ok) return { ok: true, msg: said, ...(report ? { report } : {}) };
    return refusal !== undefined ? { ok: false, msg: refusal, delivery: "refused" } : { ok: false, msg: `${target}${NOT_REACHABLE_SAID}`, delivery: "unknown" };
  };
  return {
    list: async () => Promise.all((await all()).filter((c) => c.id !== p.here()).map(listOf)),
    names: async () => new Map((await all()).map((c) => [c.id, c.name])),
    here: async () => (await all()).find((c) => c.id === p.here())?.name,
    message: (computer, m) => ask(computer, { cmd: "agent.message", to: m.to, text: m.text, from: m.from, sender: m.sender, ...(m.caps ? { caps: m.caps } : {}), ...(m.thread ? { thread: m.thread } : {}), hop: m.hop, ...(m.reply ? { reply: true } : {}), ...(m.kind ? { messageKind: m.kind } : {}), ...(m.approved !== undefined ? { approved: m.approved } : {}), ...(m.team ? { team: m.team } : {}), ...(m.context ? { context: m.context } : {}) }),
    request: (computer, r) => ask(computer, { cmd: "agent.remote", ...r }, r.action === "wait" ? WAIT_TALK_MS : undefined),
  };
}
