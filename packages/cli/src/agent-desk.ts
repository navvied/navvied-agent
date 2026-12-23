import { randomBytes } from "node:crypto";
import { agentRights, answerFor, type AgentBook, type AgentControl, type AgentMessage, type NamedAgent, type Team } from "@navvied/engine";

export const PERSON = "person";
export const AGENTS_FOLDER = "agents";
const PERSON_NAME = "you";

export interface RunningAgent { prompt(text: string): void; stop(): void; busy(): boolean }
export interface DeskHost { start(agent: NamedAgent): RunningAgent | string; toPerson(text: string): void }
export const NOT_WAKEABLE_HERE = "Agents wake only while navvied runs as an app or a service; its messages wait until then.";
export const offlineHost: DeskHost = { start: () => NOT_WAKEABLE_HERE, toPerson: () => undefined };
export interface AgentView extends NamedAgent { on: boolean; busy: boolean }

interface On { run: RunningAgent; current?: AgentMessage; waiting: AgentMessage[] }

const rendered = (m: AgentMessage): string => m.reply ? `Answer from ${m.from}: ${m.text}` : m.task ? `Task from ${m.from}: ${m.text}` : `Message from ${m.from}${m.team ? ` to the ${m.team} team` : ""}: ${m.text}`;
const thread = (): string => randomBytes(4).toString("hex");

export class AgentDesk {
  readonly #on = new Map<string, On>();
  constructor(private readonly book: AgentBook, private readonly host: DeskHost, private readonly changed: () => void) {}

  view(): { items: AgentView[]; teams: Team[] } {
    return { items: this.book.list().map((a) => ({ ...a, on: this.#on.has(a.id), busy: this.#on.get(a.id)?.run.busy() ?? false })), teams: this.book.teams() };
  }

  controlFor(who: string): AgentControl {
    return {
      list: () => this.#listText(),
      message: (to, text) => this.#message(who, to, text),
      wake: (name) => this.#act(who, "wake", name, (a) => this.#wake(a)),
      stop: (name) => this.#act(who, "stop", name, (a) => this.#stop(a)),
      assign: (name, text) => this.#act(who, "assign", name, (a) => this.#assign(who, a, text)),
    };
  }

  turnEnded(id: string, text: string): void {
    const on = this.#on.get(id), agent = this.book.find(id);
    if (!on || !agent) return;
    const asked = on.current;
    on.current = undefined;
    if (asked) this.#answer(agent, asked, text);
    const next = on.waiting.shift();
    if (next && this.#on.get(id) === on) this.#send(on, next);
  }

  #answer(agent: NamedAgent, asked: AgentMessage, text: string): void {
    const answer = answerFor(asked, agent.reply ?? "answer", text);
    if (!answer) return;
    if (answer.to === PERSON_NAME) { this.host.toPerson(`${agent.name} answered: ${text}`); return; }
    const to = this.book.find(answer.to);
    if (to) this.#deliver(to, answer);
  }

  stopAll(): void { for (const [id, on] of this.#on) { on.run.stop(); this.#on.delete(id); } }

  #nameOf(who: string): string { return who === PERSON ? PERSON_NAME : this.book.find(who)?.name ?? PERSON_NAME; }
  #whoAs(who: string): "person" | NamedAgent { return who === PERSON ? "person" : this.book.find(who) ?? "person"; }

  #listText(): string {
    const { items, teams } = this.view();
    if (!items.length) return "There are no other agents yet.";
    const rows = items.map((a) => `${a.name}${a.team ? ` (${a.leader ? "leader of" : "in"} ${a.team})` : ""}: ${a.on ? (a.busy ? "on, working" : "on") : "off"}`);
    return `${rows.join("\n")}${teams.length ? `\nTeams: ${teams.map((t) => `${t.name} (${t.members.join(", ")})`).join("; ")}` : ""}`;
  }

  #unknown(name: string): string {
    const names = this.book.list().map((a) => a.name);
    return `There is no agent or team called ${name}.${names.length ? ` The agents are: ${names.join(", ")}.` : " There are no agents yet."}`;
  }

  #act(who: string, action: "wake" | "stop" | "assign", name: string, run: (a: NamedAgent) => string): string {
    const target = this.book.find(name);
    if (!target) return this.#unknown(name);
    if (!agentRights(this.#whoAs(who), action, target)) return `${this.#nameOf(who).replace(/^you$/, "You")} may not ${action} ${target.name}: only the person, or ${target.name}'s own leader, can.`;
    return run(target);
  }

  #wake(a: NamedAgent): string {
    if (this.#on.has(a.id)) return `${a.name} is already on.`;
    const run = this.host.start(a);
    if (typeof run === "string") return run;
    this.#on.set(a.id, { run, waiting: [] });
    for (const m of this.book.take(a.id)) this.#deliver(a, m);
    this.changed();
    return `${a.name} is on.`;
  }

  #stop(a: NamedAgent): string {
    const on = this.#on.get(a.id);
    if (!on) return `${a.name} is already off.`;
    on.run.stop();
    this.#on.delete(a.id);
    this.changed();
    return `${a.name} is off.`;
  }

  #assign(who: string, a: NamedAgent, text: string): string {
    this.#deliver(a, { from: this.#nameOf(who), to: a.name, text, thread: thread(), hop: 1, reply: false, task: true });
    const woke = this.#on.has(a.id) ? `${a.name} is on.` : this.#wake(a);
    return this.#on.has(a.id) ? `${a.name} has the task and is on.` : `${a.name} has the task. ${woke}`;
  }

  #message(who: string, to: string, text: string): string {
    const from = this.#nameOf(who);
    const agent = this.book.find(to);
    if (agent) {
      this.#deliver(agent, { from, to: agent.name, text, thread: thread(), hop: 1, reply: false });
      return this.#on.has(agent.id) ? `Sent to ${agent.name}.` : `${agent.name} is off: the message waits until ${agent.name} is woken.`;
    }
    const team = this.book.teams().find((t) => t.name.toLowerCase() === to.trim().toLowerCase());
    if (!team) return this.#unknown(to);
    const id = thread();
    for (const name of team.members) { const member = this.book.find(name)!; this.#deliver(member, { from, to: member.name, text, thread: id, hop: 1, reply: false, team: team.name }); }
    return `Sent to the ${team.name} team: ${team.members.join(", ")}.`;
  }

  #deliver(a: NamedAgent, m: AgentMessage): void {
    const on = this.#on.get(a.id);
    if (!on) { this.book.post(a.id, m); return; }
    if (on.current || on.run.busy()) on.waiting.push(m); else this.#send(on, m);
  }

  #send(on: On, m: AgentMessage): void {
    on.current = m;
    on.run.prompt(rendered(m));
  }
}
