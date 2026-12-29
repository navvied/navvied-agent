import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { SESSIONS_META_FILE, SessionMetaFile, removedAmong } from "./session-meta.ts";
import { whyOf } from "./why.ts";
import type { Ask, Asked, DeskBook, Heard } from "./desk-book.ts";
import { LETTER_KEPT_MS, Letters, lostOnTheWay, pauseFor, type Letter, type Pause } from "./letters.ts";
import { AGENT_FILE, AgentProfiles, FileSessionStore, NotSaved, STATE_WORDS, TeamBook, lockedChange, parseAgentFile, writeAtomically, agentMessage, agentRights, answerFor, isReady, pendingEvent, pendingNotes, replyText, resolvePending, thisProcess, type AgentAction, type AgentControl, type AgentMessage, type AgentProfile, type AgentRequest, type MemoryPaths, type NamedAgent, type Saved, type Team, type TeamTask } from "@navvied/engine";
import { AGENT_ID, AGENT_ID_CHARS, AGENT_MOST_HOPS, TEAM_CONTEXT_CHARS, TEAM_CONTEXT_LINES, TEAM_NAME, TEAM_NAME_MOST, awayAgentId, awayAgentOf, teamConversationId, type AgentInfo, type AgentModelInfo, type Effort, type StoppedBy, type TeamContextLine, type TeamSaid, type MemoryPendingItem, type AgentMessageKind, type AgentRemoteCommand, type AgentState, type EngineEvent, type PromptFrom, type SessionKind, type TeamFeedLine, type TeamTaskInfo } from "@navvied/protocol";

const PERSON = "person";
export const AGENTS_FOLDER = "agents";
export const TEAMS_FOLDER = "teams";
const PERSON_NAME = "you";
const UNTITLED = "Untitled conversation";
const OLD_CONVERSATION_FILE = "session";
export const CARRIED_FILE = ".carried-v046";
const TEAM_PLAN_FILE = ".carried-teams.json";
const CARRY_WAITS = "The agents of the earlier release could not be carried over yet; navvied tries again at the next start.";
const NOT_REACHABLE = "not reachable";
const carryLost = (name: string): string => `${name} could not be brought over from the earlier version.`;
export const NOT_REACHABLE_SAID = " is not reachable.";
const spawnedSoul = (team: string, leader: string): string => `A member of the ${team} team, led by ${leader}. Do the tasks you are given and answer with what you did.`;
const stateOf = (a: { on: boolean; busy: boolean }): string => (a.busy ? "working" : a.on ? "ready" : "asleep, a message wakes it");
const ANSWERED_KINDS: ReadonlySet<AgentMessageKind> = new Set(["message", "task_assignment"]);

export interface Conversation { id: string; title?: string; running?: boolean }
export interface Caller { id?: string; person: boolean; folder?: string }
export const PERSON_CALLER: Caller = { person: true };
export interface Handed { text: string; qid: string; from: PromptFrom; mode?: "plan" | "usual" }
export interface RunningAgent { prompt(message: Handed): void; stop(cancelTurn: boolean, by: StoppedBy): void; busy(): boolean }
export interface Turn { title?: string; running: boolean }
export interface DeskHost { start(agent: NamedAgent): RunningAgent | string; toPerson(text: string): void; attached?(conversation: string): RunningAgent | undefined; turnOf?(conversation: string, kind: SessionKind): Turn | undefined; cancel?(conversation: string, kind: SessionKind): void }
export const NOT_WAKEABLE_HERE = "Agents wake only while navvied runs as an app or a service; its messages wait until then.";
export const offlineHost: DeskHost = { start: () => NOT_WAKEABLE_HERE, toPerson: () => undefined };
export interface AgentView extends NamedAgent { on: boolean; busy: boolean; reachable?: false; picture?: string }
const UNREACHABLE = "unreachable";
type SeenState = AgentState | typeof UNREACHABLE;
export interface AwayAgent { id: string; name: string; on: boolean; busy: boolean; team?: string }
export interface AwayComputer { id: string; name: string; reachable: boolean; items: AwayAgent[] }
export interface AwayMessage { to: string; from: string; sender?: string; caps?: string[]; thread?: string; text: string; reply?: true; hop: number; kind?: AgentMessageKind; approved?: boolean; team?: string; context?: TeamContextLine[] }
export type AwayRequest = Omit<AgentRemoteCommand, "cmd">;
export interface AwaySaid { ok: boolean; msg: string; delivery?: "refused" | "unknown" }
export interface Away { list(): Promise<AwayComputer[]>; here(): Promise<string | undefined>; names(): Promise<ReadonlyMap<string, string>>; message(computer: string, m: AwayMessage): Promise<AwaySaid>; request(computer: string, r: AwayRequest): Promise<AwaySaid> }
const no = (msg: string): AwaySaid => ({ ok: false, msg });
const yes = (msg: string): AwaySaid => ({ ok: true, msg });
const THROUGH_RELAY = "A request from another computer must come through the relay from a computer of the account.";
const NEEDS_SENDER = "A message from another computer must carry the id of the agent that sends it.";
export interface DeskParts { profiles: AgentProfiles; teams: TeamBook; host: DeskHost; say(e: EngineEvent): void; conversations?(named: readonly string[]): readonly Conversation[]; gone?(named: readonly string[]): readonly string[]; modelChosen?(conversation: string, model: string): void; away?: Away; named?(conversation: string, name: string): void; watch?(computers: readonly string[]): void; memory?(conversation: string): MemoryPaths; models?(): AgentModelInfo[]; noted?(what: string, error: unknown): void; now?(): number; stateRetryMs?: readonly number[]; answersKept?: number; pause?: Pause; book?: Pick<DeskBook, "read" | "save"> }

interface Sent { message: AgentMessage; qid: string; read: boolean }
interface On { run: RunningAgent; sent: Sent[]; waiting: AgentMessage[]; returned?: ReadonlySet<string>; planning: boolean; stopping: boolean; borrowed?: true }
const SETTLED_KEPT = 200;
const ALREADY = Symbol("already settled");
const ANSWER_OF: Partial<Record<AgentMessageKind, Ask["kind"]>> = { plan_approval_response: "plan", stop_approved: "stop", stop_refused: "stop" };
const NO_SENDER = "unknown:";
const RELAYED = "relayed";
const LEGACY_AWAY = new RegExp(`^away:(${AGENT_ID_CHARS}):(.+)$`);
const INTERRUPTED = "You were stopped part-way through this. Check what is already done before you go on.";
const senderOf = (me: Actor): string => me.agent?.id ?? (me.rights === "person" ? PERSON : NO_SENDER);
const stampOf = (me: Actor, as?: NamedAgent): { from: string; sender: string; caps?: string[] } => {
  const sender = as?.id ?? senderOf(me), caps = (me.rights === "person" ? [] : me.rights.map((a) => a.id)).filter((id) => id !== sender);
  return { from: as?.name ?? me.name, sender, ...(caps.length ? { caps } : {}) };
};
const asItself = (agent: NamedAgent): Actor => ({ name: agent.name, rights: [agent], agent });
const onWireStamp = (s: { from: string; sender?: string; caps?: string[] }): { from: string; sender: string; caps?: string[] } => ({ from: s.from, sender: onWire(s.sender), ...capsOnWire(s.caps) });
const onWire = (sender: string | undefined): string => (sender && AGENT_ID.test(sender) ? sender : RELAYED);
const capsOnWire = (caps: readonly string[] | undefined): { caps?: string[] } => (caps?.length ? { caps: caps.map(onWire) } : {});
const selfOf = (me: Actor): NamedAgent | undefined => (me.rights === "person" || me.rights.every((a) => a.id === me.agent?.id) ? me.agent : undefined);
const authorOf = (me: Actor, target: NamedAgent): NamedAgent | undefined => (me.rights === "person" ? me.agent : me.rights.find((a) => a.id !== target.id && agentRights(a, "stop", target)) ?? me.agent);
const chainOf = (sender: NamedAgent | undefined, caps: readonly string[], resolve: (id: string) => NamedAgent): NamedAgent[] => {
  const all = [...(sender ? [sender] : []), ...caps.map(resolve)];
  return all.filter((a, i) => all.findIndex((b) => b.id === a.id) === i);
};
const allows = (rights: Actor["rights"], action: AgentAction, target: NamedAgent): boolean => rights === "person" || rights.every((a) => agentRights(a, action, target));
const mayNot = (me: Actor, action: string, target: NamedAgent): string => `${me.name.replace(/^you$/, "You")} may not ${action} ${target.name}: only the person, or ${target.name}'s own leader, can.`;
const subjectOf = (k: Ask): string => (k.kind === "plan" ? k.from : k.to);
type Outgoing = Omit<AgentMessage, "from" | "to" | "hop" | "reply">;
interface Actor { name: string; rights: "person" | NamedAgent[]; agent?: NamedAgent; folder?: string; screen?: true }

const ON_COMPUTER = " on ";
const folded = (text: string): string => text.trim().toLowerCase().replace(/[\u2018\u2019\u02bc`]/g, "'");
const same = (a: string, b: string): boolean => folded(a) === folded(b);
const LISTED_STATE = /:\s*(?:on(?:,\s*working)?|off|working|ready|asleep(?:,\s*a message wakes it)?|not reachable)\s*$/i;
const LISTED_TEAM = /\s+\((?:leader of|in) [^)]*\)\s*$/i;
const ENDED_WITHOUT_WORDS = "My turn ended without an answer.";
const stoppedWords = (by: StoppedBy, text: string): string => `${by === "person" || by === "closing" ? "The person" : by.name} stopped me before I finished.${text.trim() ? ` What I had so far: ${text.trim()}` : ""}`;
const tooManyHops = (to: string, me: string): string => `${to} and ${me} have gone back and forth ${AGENT_MOST_HOPS} times in this talk; tell the person what you have instead.`;
const answered = (): undefined => undefined;
const begun = (m: AgentMessage): AgentMessage => ({ ...m, interrupted: true, tries: (m.tries ?? 0) + 1 });
const letGoOf = ({ held: _held, ...m }: AgentMessage): AgentMessage => m;
const lastOfEach = (messages: readonly AgentMessage[]): AgentMessage[] => messages.filter((m, i) => !messages.some((later, j) => j > i && later.sender === m.sender && later.from === m.from));
const ANSWERS_LATER = "I answer when I am on again.";
const MOST_TRIES = 3;
const GAVE_UP = "I was cut off three times while I worked on this, so I stopped. Ask again if you still want it.";
const alreadyThere = (name: string): string => `${name} already has this message and has not finished it, so it was not sent again.`;
const KEPT_FOR_LATER = " Your message is kept and goes out by itself once it is.";
const QUOTED_CHARS = 200;
const undeliveredWords = (l: Letter, why: string | undefined): string => `${why ? `Your message was refused: ${why}` : "Your message was not delivered: that computer could not be reached for 24 hours."} You wrote: ${cut(l.message.text, QUOTED_CHARS)}`;
const heardKey = (m: AwayMessage, computer: string): string | undefined => (m.thread && (m.reply || ANSWERED_KINDS.has(m.kind ?? "message")) ? createHash("sha256").update(JSON.stringify([computer, m.sender, m.to, m.thread, m.hop, m.reply === true, m.text])).digest("base64url") : undefined);
const COULD_NOT_ANSWER = "I could not answer: ";
const NOT_FINISHED = "I did not finish: ";
const answerWords = (text: string, failed: string | undefined): string => {
  const said = text.trim();
  if (failed) return said ? `${said}\n\n${NOT_FINISHED}${failed}` : `${COULD_NOT_ANSWER}${failed}`;
  return said || ENDED_WITHOUT_WORDS;
};
const asListed = (to: string): string => to.replace(LISTED_STATE, "").replace(LISTED_TEAM, "").trim();
const THREAD_BYTES = 16;
const thread = (): string => randomBytes(THREAD_BYTES).toString("hex");
export const ANSWER_KEPT_MS = LETTER_KEPT_MS;
export const STATE_RETRY_MS: readonly number[] = [1_000, 5_000, 20_000];
export const ANSWERS_KEPT = 1_000;
const NOT_ASKED = "That answer belongs to no question this computer asked.";
const askedKey = (thread: string, computer: string, agent: string): string => `${thread}:${computer}:${agent}`;
const BODY: Record<AgentMessageKind, (m: AgentMessage) => string> = {
  message: (m) => m.text,
  task_assignment: (m) => m.text,
  plan_approval_request: (m) => `Plan to approve or refuse: ${m.text}`,
  plan_approval_response: (m) => (m.approved ? "Your plan is approved." : `Your plan is refused${m.text ? `: ${m.text}` : "."}`),
  stop_request: () => "Asks you to stop. Answer with approve or refuse.",
  stop_approved: () => "Approved your stop.",
  stop_refused: (m) => `Refused to stop${m.text ? `: ${m.text}` : "."}`,
};
const infoOf = ({ reply, plan, ...a }: AgentView): AgentInfo => ({ ...a, ...(reply ? { reply: replyText(reply) } : {}), ...(plan ? { plan } : {}) });
const cut = (t: string, most: number): string => (t.length > most ? `${t.slice(0, most - 1)}…` : t);
const contextLine = (l: TeamSaid): TeamContextLine => ({ from: l.from, text: cut(l.text.replace(/\s+/g, " ").trim(), TEAM_CONTEXT_CHARS) });
const contextOf = (lines: readonly TeamContextLine[]): string => (lines.length ? `The team conversation so far:\n${lines.map((l) => `${l.from}: ${l.text}`).join("\n")}\n\n` : "");
const rendered = (m: AgentMessage, team: string | undefined, context: readonly TeamContextLine[]): string => {
  const kind = m.reply ? "answer" : m.kind ?? "message";
  const body = `${contextOf(context)}${m.reply ? m.text : BODY[m.kind ?? "message"](m)}`;
  return agentMessage({ from: m.from, kind, ...((m.team ?? team) ? { team: (m.team ?? team)! } : {}) }, m.interrupted ? `${INTERRUPTED}\n\n${body}` : body);
};
const mentioned = (text: string, members: readonly NamedAgent[]): NamedAgent[] => members.filter((a) => [...text.matchAll(/@([\p{L}\p{N}_-]+)/gu)].some((m) => same(m[1]!, a.name)));

const idle = ({ running: _running, ...c }: Conversation): Conversation => c;
const awayName = (name: string, computer: string | undefined): string => `${name} on ${computer ?? "another computer"}`;

export function membersOf(profileOf: (id: string) => AgentProfile | undefined, teams: TeamBook, conversations: readonly Conversation[], computers: ReadonlyMap<string, string> = new Map()): NamedAgent[] {
  const placed = new Map<string, { team: string; leader: boolean; label?: string }>();
  for (const name of teams.names()) { const t = teams.of(name)!; for (const id of t.members) placed.set(id, { team: name, leader: t.leader === id, ...(t.names?.[id] ? { label: t.names[id] } : {}) }); }
  const withTeam = (a: NamedAgent): NamedAgent => { const p = placed.get(a.id); return p ? { ...a, team: p.team, ...(p.leader ? { leader: true } : {}) } : a; };
  const listed = conversations.map((c): NamedAgent => {
    const profile = profileOf(c.id);
    return withTeam({ ...profile, id: c.id, name: c.title?.trim() || profile?.name || UNTITLED, soul: profile?.soul ?? "" });
  });
  const away = [...placed].flatMap(([id, p]) => { const at = awayAgentOf(id); return at ? [withTeam({ id, name: awayName(p.label ?? at.id, computers.get(at.computer)), soul: "" })] : []; });
  return [...listed, ...away];
}

const OLD_TEAM_FALLBACK = "team";
const validTeam = (old: string): string => {
  const name = old.replace(/[^\p{L}\p{N} _-]+/gu, "-").replace(/^[^\p{L}\p{N}]+/u, "").slice(0, TEAM_NAME_MOST).replace(/[\s_-]+$/u, "");
  return TEAM_NAME.test(name) ? name : OLD_TEAM_FALLBACK;
};

function teamNames(olds: readonly string[], taken: Set<string>): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  const ordered = [...new Set(olds)].sort((a, b) => Number(!TEAM_NAME.test(a)) - Number(!TEAM_NAME.test(b)) || (a < b ? -1 : a > b ? 1 : 0));
  for (const old of ordered) {
    const base = validTeam(old);
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base.slice(0, TEAM_NAME_MOST - `-${n}`.length)}-${n}`;
    taken.add(name.toLowerCase());
    out.set(old, name);
  }
  return out;
}

function becomes(profiles: AgentProfiles, a: AgentProfile, conversation: string, failed: (what: string) => void): string | undefined {
  const twin = profiles.profile(conversation);
  if (twin) {
    rmSync(join(profiles.dir, a.id, OLD_CONVERSATION_FILE), { force: true });
    failed(`${a.name} could not become its conversation ${conversation}: that conversation is already the agent ${twin.name}. ${a.name} stays an agent of its own.`);
    return a.id;
  }
  try { return profiles.adopt(a.id, conversation, OLD_CONVERSATION_FILE) ? conversation : a.id; } catch (error) {
    failed(`${a.name} could not become its conversation ${conversation}: ${whyOf(error)}`);
    return undefined;
  }
}

export interface Carry { profiles: AgentProfiles; teams: TeamBook; conversations(named: readonly string[]): readonly Conversation[]; named(conversation: string, name: string): void; failed(line: string, error?: unknown): void; logged(line: string, error?: unknown): void }

interface Old { a: AgentProfile; raw: string; nameless?: true }
const FRONT = /^\uFEFF?---\r?\n/;
const FRONT_BLOCK = /^\uFEFF?---\r?\n(?:([\s\S]*?)\r?\n)?---(?=\r?\n|$)/;
const namedAs = (id: string, raw: string): string => {
  const block = FRONT_BLOCK.exec(raw);
  if (!block) return `---\nname: ${id}\n---\n\n${raw.replace(FRONT, "")}`;
  const fields = (block[1] ?? "").split(/\r?\n/).filter((l) => l.trim() && !/^\s*name\s*:/i.test(l));
  return `---\n${[`name: ${id}`, ...fields].join("\n")}\n---${raw.slice(block[0].length)}`;
};
const oldTeamOf = (raw: string): string | undefined => /^team:\s*(.+)$/m.exec(raw)?.[1]?.trim();

export function carryOldAgents(c: Carry): void {
  const marker = join(c.profiles.dir, CARRIED_FILE);
  if (existsSync(marker)) return;
  try { lockedChange(marker, () => { if (!existsSync(marker)) carryLocked(c, marker); }); } catch (error) {
    if (!(error instanceof NotSaved && error.reason === STATE_WORDS.anotherIsSaving)) c.failed(CARRY_WAITS, error);
  }
}

function carryLocked(c: Carry, marker: string): void {
  let finished = true;
  const olds = c.profiles.ids().flatMap((id): Old[] => {
    try {
      const raw = readFileSync(join(c.profiles.dir, id, AGENT_FILE), "utf8"), a = c.profiles.profile(id);
      if (a) return [{ a, raw }];
      c.logged(`The agent kept in the folder ${id} had no name, so it is carried over as ${id}.`);
      return [{ a: parseAgentFile(id, namedAs(id, raw)) ?? { id, name: id, soul: raw.trim() }, raw, nameless: true }];
    } catch (error) { c.logged(`The agent kept in the folder ${id} could not be read.`, error); c.failed(carryLost(id)); }
    finished = false;
    return [];
  }).sort((x, y) => x.a.name.localeCompare(y.a.name) || x.a.id.localeCompare(y.a.id));
  const known = olds.length ? conversationIds(c, olds.map(({ a }) => a.id)) : new Set<string>();
  const names = known && teamPlan(c, olds.flatMap(({ raw }) => oldTeamOf(raw) ?? []));
  if (!known || !names) return;
  const placed = new Set(c.teams.names().flatMap((n) => c.teams.of(n)!.members));
  for (const old of olds) {
    const { a } = old;
    if (!existsSync(join(c.profiles.dir, a.id, AGENT_FILE))) continue;
    try { finished = carryOne(c, old, { names, placed, known }) && finished; } catch (error) { finished = false; c.logged(`${a.name} could not be carried over.`, error); c.failed(carryLost(a.name)); }
  }
  if (!finished) return;
  rmSync(join(c.profiles.dir, TEAM_PLAN_FILE), { force: true });
  writeAtomically(marker, "");
}

function keptPlan(file: string): Record<string, string> {
  try {
    const plan: unknown = JSON.parse(readFileSync(file, "utf8"));
    return plan && typeof plan === "object" && !Array.isArray(plan) && Object.values(plan).every((n) => typeof n === "string" && TEAM_NAME.test(n)) ? plan as Record<string, string> : {};
  } catch { return {}; }
}

function teamPlan(c: Carry, olds: readonly string[]): ReadonlyMap<string, string> | undefined {
  const file = join(c.profiles.dir, TEAM_PLAN_FILE);
  let kept = keptPlan(file);
  const missing = olds.filter((o) => kept[o] === undefined);
  if (missing.length) {
    kept = { ...kept, ...Object.fromEntries(teamNames(missing, new Set(Object.values(kept).map((n) => n.toLowerCase())))) };
    writeAtomically(file, JSON.stringify(kept));
  }
  return new Map(Object.entries(kept));
}

function conversationIds(c: Carry, ids: readonly string[]): ReadonlySet<string> | undefined {
  try { return new Set(c.conversations(ids).map((x) => x.id)); } catch (error) { c.failed(CARRY_WAITS, error); return undefined; }
}

function carryOne(c: Carry, { a, raw, nameless }: Old, seen: { names: ReadonlyMap<string, string>; placed: ReadonlySet<string>; known: ReadonlySet<string> }): boolean {
  const file = join(c.profiles.dir, a.id, OLD_CONVERSATION_FILE);
  const conversation = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  if (conversation === a.id) rmSync(file, { force: true });
  const id = conversation && conversation !== a.id ? becomes(c.profiles, a, conversation, c.failed) : a.id;
  if (!id) return false;
  if (id !== a.id || !seen.known.has(id)) c.named(id, a.name);
  const old = oldTeamOf(raw), team = old ? seen.names.get(old)! : undefined;
  const refused = team && !seen.placed.has(id) ? c.teams.join(team, id, /^leader:\s*true\s*$/m.test(raw) && !c.teams.of(team)?.leader) : undefined;
  if (refused) c.failed(`${a.name} could not join the ${team} team: ${refused}`);
  if ((team && !seen.placed.has(id) && !refused) || nameless) c.profiles.save({ ...a, id });
  return true;
}

export function teamsOf(members: readonly NamedAgent[]): Team[] {
  const byName = new Map<string, Team>();
  for (const a of members) {
    if (!a.team) continue;
    const t = byName.get(a.team) ?? { name: a.team, members: [] };
    t.members.push(a.name);
    if (a.leader && !t.leader) t.leader = a.name;
    byName.set(a.team, t);
  }
  return [...byName.values()].map((t) => ({ ...t, members: t.members.sort() })).sort((a, b) => a.name.localeCompare(b.name));
}

function storedConversations(store: FileSessionStore, meta: SessionMetaFile, named: readonly string[]): Conversation[] {
  const m = meta.read(), gone = new Set(m.removed), recent = store.list();
  const listed = new Set(recent.map((c) => c.id));
  const more = named.filter((id) => !listed.has(id) && (m.titles[id] !== undefined || store.has(id))).map((id) => ({ id, title: m.titles[id] ?? "" }));
  return [...recent.map((c) => ({ id: c.id, title: m.titles[c.id] ?? c.title })), ...more].filter((c) => !gone.has(c.id)).map(({ id, title }) => ({ id, ...(title ? { title } : {}) }));
}

export function offlineDesk(place: string, storeDir: string): AgentDesk {
  const profiles = new AgentProfiles(join(place, AGENTS_FOLDER)), teams = new TeamBook(join(place, TEAMS_FOLDER));
  const store = new FileSessionStore(storeDir), meta = new SessionMetaFile(join(dirname(storeDir), SESSIONS_META_FILE));
  const conversations = (named: readonly string[]): Conversation[] => storedConversations(store, meta, named);
  const named = (conversation: string, name: string): void => { meta.update((m) => { m.titles[conversation] = name; }); };
  const gone = (ids: readonly string[]): string[] => removedAmong(meta.read(), ids);
  const warned = (line: string, error?: unknown): void => { process.emitWarning(error === undefined ? line : `${line} ${whyOf(error)}`); };
  carryOldAgents({ profiles, teams, conversations, named, failed: warned, logged: warned });
  return new AgentDesk({ profiles, teams, host: offlineHost, say: () => undefined, conversations, gone, named });
}

export class AgentDesk {
  readonly #on = new Map<string, On>();
  readonly #seenAway = new Map<string, AwayAgent[]>();
  #computers: ReadonlyMap<string, string> = new Map();
  readonly #awayState = new Map<string, SeenState>();
  readonly #toldState = new Map<string, AgentState>();
  readonly #cancelling = new Set<string>();
  readonly #threads = new Map<string, Omit<Asked, "key">>();
  readonly #heardLetters = new Map<string, number>();
  readonly #letters: Letters;
  readonly #statePushes = new Map<string, { next?: AwayRequest & { computer: string } }>();
  readonly #heardAt = new Map<string, number>();
  #heard = 0;
  readonly #closing = new AbortController();
  #asks: Ask[] = [];
  readonly #settled = new Map<string, { kind: Ask["kind"]; accept: boolean }>();
  #conversations: Conversation[] | undefined;
  #named: Set<string> | undefined;
  #seen = -1;
  readonly #profiles = new Map<string, AgentProfile | undefined>();
  readonly #stamps = new Map<string, string | undefined>();
  constructor(private readonly d: DeskParts) {
    const notes = d.book?.read();
    this.#asks = notes?.asks ?? [];
    for (const { key, ...asked } of notes?.asked ?? []) this.#threads.set(key, asked);
    for (const { id, ...settled } of notes?.settled ?? []) this.#settled.set(id, settled);
    for (const { key, at } of notes?.heard ?? []) this.#heardLetters.set(key, at);
    this.#letters = new Letters({
      away: { message: (computer, m) => d.away!.message(computer, m) },
      now: () => this.#now(),
      retryMs: d.stateRetryMs ?? STATE_RETRY_MS,
      pause: d.pause ?? pauseFor,
      closing: this.#closing.signal,
      changed: () => { this.#keepNotes(); this.#watch(); },
      lost: (l) => { this.#awayState.set(awayAgentId(l.computer, l.agent), UNREACHABLE); this.#changed(); },
      undelivered: (l, why) => { this.#returnToSender(l, why); },
    }, notes?.letters);
  }

  #keepNotes(): void {
    this.d.book?.save({
      asks: this.#asks,
      asked: [...this.#threads].map(([key, asked]) => ({ key, ...asked })),
      settled: [...this.#settled].map(([id, settled]) => ({ id, ...settled })),
      heard: [...this.#heardLetters].map(([key, at]): Heard => ({ key, at })),
      letters: [...this.#letters.all()],
    });
  }

  #returnToSender(l: Letter, why: string | undefined): void {
    const { thread: id, reply, hop } = l.message, words = undeliveredWords(l, why), to = l.by ? this.find(l.by) : undefined;
    if (id) { this.#threads.delete(askedKey(id, l.computer, l.agent)); this.#keepNotes(); }
    if (reply) this.d.noted?.(`an answer to ${l.name} could not be delivered`, new Error(why ?? "that computer could not be reached for 24 hours"));
    else if (to) this.#deliver(to, { from: l.name, to: to.name, text: words, thread: id ?? thread(), hop: hop + 1, reply: true, sender: awayAgentId(l.computer, l.agent) });
    else this.d.host.toPerson(`${l.name}: ${words}`);
  }

  members(): NamedAgent[] {
    this.#current();
    return membersOf((id) => this.#profileOf(id), this.d.teams, this.#conversationList(), this.#computers);
  }

  conversationsChanged(): void { this.#forgetKept(); }

  conversationRemoved(id: string): void {
    const on = this.#on.get(id);
    if (on) { on.run.stop(true, "person"); this.#on.delete(id); }
    this.#forget(id);
    this.#changed();
  }

  #forgetKept(): void { this.#conversations = undefined; this.#named = undefined; this.#profiles.clear(); }

  #current(): void {
    const version = this.d.profiles.version();
    if (version === this.#seen) return;
    this.#forgetKept();
    this.#stamps.clear();
    this.#seen = version;
  }

  #own<T>(change: () => T): T {
    const before = this.d.profiles.version(), writes = this.d.profiles.writes(), out = change();
    const after = this.d.profiles.version();
    if (before === this.#seen && after === before + this.d.profiles.writes() - writes) this.#seen = after;
    return out;
  }

  #forget(id: string): void {
    this.d.teams.leave(id);
    this.#own(() => this.d.profiles.remove(id));
    this.#named?.delete(id);
    this.#profiles.delete(id);
    this.#stamps.delete(id);
    this.#conversations = this.#conversations?.filter((c) => c.id !== id);
  }

  #namedIds(): Set<string> { return (this.#named ??= new Set(this.d.profiles.ids())); }

  #profileOf(id: string): AgentProfile | undefined {
    if (!this.#namedIds().has(id)) return undefined;
    if (!this.#profiles.has(id)) this.#profiles.set(id, this.d.profiles.profile(id));
    return this.#profiles.get(id);
  }

  #conversationList(): Conversation[] {
    this.#current();
    if (this.#conversations) return this.#conversations;
    const named = (): string[] => [...new Set([...this.#namedIds(), ...this.d.teams.names().flatMap((n) => this.d.teams.of(n)!.members.filter((id) => !awayAgentOf(id)))])];
    for (const id of this.d.gone?.(named()) ?? []) this.#forget(id);
    const list = [...(this.d.conversations?.(named()) ?? [])], ids = new Set(list.map((c) => c.id));
    for (const id of [...this.#stamps.keys()]) if (!ids.has(id)) this.#stamps.delete(id);
    return (this.#conversations = list);
  }

  #write(profile: Omit<AgentProfile, "soul"> & { soul?: string }): Saved {
    const saved = this.#own(() => this.d.profiles.save(profile));
    if (saved.ok) { this.#namedIds().add(saved.value.id); this.#profiles.set(saved.value.id, saved.value); }
    return saved;
  }
  find(nameOrId: string): NamedAgent | undefined { const all = this.members(); return all.find((a) => a.id === nameOrId) ?? all.find((a) => same(a.name, nameOrId)); }

  view(): { items: AgentView[]; teams: Team[] } {
    const members = this.members();
    return { items: members.map((a) => ({ ...a, ...this.#stateOf(a), ...this.#pictureOf(a) })), teams: teamsOf(members) };
  }

  event(): EngineEvent {
    const { items, teams } = this.view();
    const models = this.d.models?.();
    return { ev: "agents", items: items.map(infoOf), teams, ...(models ? { models } : {}) };
  }

  turnChanged(id: string, ended: boolean): void {
    if (ended) for (const kind of ["agent", "chat"] as const) this.#cancelling.delete(`${kind}:${id}`);
    this.#conversations = this.#conversationList().map((c) => (c.id !== id ? c : ended ? idle(c) : { ...c, running: true }));
    const a = this.find(id);
    if (!a || a.id !== id) return;
    this.d.say({ ev: "agent", item: infoOf({ ...a, ...this.#stateOf(a), ...this.#pictureOf(a) }) });
    this.#tellLeader(a);
  }

  tasks(team: string): TeamTaskInfo[] { const all = this.d.teams.tasks(team); return all.map((t) => ({ ...t, ready: isReady(t, all) })); }

  controlFor(caller: Caller | (() => Caller)): AgentControl {
    return {
      act: (r, from) => {
        const me = this.#actor(typeof caller === "function" ? caller() : caller);
        return this.#act(from && me.rights === "person" ? this.#turnActor(from, me) : me, r);
      },
    };
  }

  screen(): AgentControl { return { act: (r) => this.#act({ ...this.#actor(PERSON_CALLER), screen: true }, r) }; }

  screenStop(id: string, kind: SessionKind): string {
    const a = kind === "agent" ? this.find(id) : undefined, key = `${kind}:${id}`;
    if (a?.id === id && this.#cancelling.has(key)) return `${a.name} is already off.`;
    if (a?.id === id && this.#on.has(id)) { if (this.#stateOf(a).busy) this.#cancelling.add(key); return this.#stop(a, { ...this.#actor(PERSON_CALLER), screen: true }); }
    return this.#cancelTurn(id, kind);
  }

  #cancelTurn(id: string, kind: SessionKind): string {
    const turn = this.d.host.turnOf?.(id, kind), key = `${kind}:${id}`;
    if (!turn) return "That conversation is gone.";
    const name = turn.title ?? UNTITLED;
    if (!turn.running || this.#cancelling.has(key)) return `${name} is already off.`;
    this.#cancelling.add(key);
    this.d.host.cancel?.(id, kind);
    return `${name} is off.`;
  }

  #turnActor(from: PromptFrom, me: Actor): Actor {
    const caps = [from.agent, ...(from.caps ?? [])].filter((id) => id !== PERSON);
    if (!caps.length) return me;
    const all = this.members();
    return { ...me, rights: chainOf(me.agent, caps, (id) => all.find((a) => a.id === id) ?? { id, name: id === from.agent ? from.name : id, soul: "" }) };
  }

  #chain(computer: string, sender: NamedAgent, caps: readonly string[] | undefined): NamedAgent[] {
    return chainOf(sender, caps ?? [], (c) => { const id = awayAgentId(computer, c); return this.find(id) ?? { id, name: awayName(c, this.#computers.get(computer)), soul: "" }; });
  }

  teamPending(): MemoryPendingItem[] {
    return this.d.teams.names().flatMap((name) => { const paths = this.#teamPaths(name); return paths ? pendingEvent(paths).items.filter((n) => n.scope === "team") : []; });
  }

  decideNote(caller: Caller, asked: MemoryPaths, id: string, accept: boolean, today: string): string { return this.#decideNote(this.#actor(caller), asked, id, accept, today); }

  #decideNote(me: Actor, asked: MemoryPaths, id: string, accept: boolean, today: string): string {
    const held = (p: MemoryPaths | undefined): boolean => !!p && pendingNotes(p).some((n) => n.id === id);
    const paths = held(asked) ? asked : me.rights === "person" ? this.d.teams.names().map((name) => this.#teamPaths(name)).find(held) ?? asked : asked;
    const note = pendingNotes(paths).find((n) => n.id === id);
    if (note?.scope !== "team") return me.rights === "person" ? resolvePending(paths, id, accept, today) : `Nothing from ${id} waits for your answer.`;
    const team = paths.teamName;
    if (!team) return "That team is gone.";
    if (me.rights !== "person" && this.d.teams.of(team)?.leader !== selfOf(me)?.id) return `Only the ${team} team's leader or the person answers a team note.`;
    const said = resolvePending(paths, id, accept, today, "team");
    if (!said.startsWith("Error")) this.#record(team, { from: me.name, to: team, kind: "memory", text: `${accept ? "accepted" : "refused"}: ${note.text}` });
    return said;
  }

  teamSay(team: string, text: string): string {
    const t = this.d.teams.of(team);
    if (!t?.members.length) return `There is no team called ${team}.`;
    const members = this.members().filter((a) => t.members.includes(a.id));
    const named = mentioned(text, members);
    const to = named.length ? named : members.filter((a) => a.id === t.leader);
    if (!to.length) return `The ${team} team has no leader: name a member with @, such as @${members[0]!.name}.`;
    const id = thread(), me = this.#actor(PERSON_CALLER);
    this.#said(team, me.name, text, named);
    for (const a of to) this.#tell(me, a, { kind: "message", text, thread: id, team });
    return `Sent to ${to.map((a) => a.name).join(", ")}.`;
  }

  teamConversation(team: string): EngineEvent { return { ev: "team.conversation", team, id: teamConversationId(team), items: this.d.teams.conversation(team) }; }

  feed(): EngineEvent { return { ev: "agents.feed", items: this.d.teams.feed(undefined) }; }

  setPicture(id: string, data: Buffer): string | undefined {
    const a = this.find(id);
    if (!a || awayAgentOf(a.id)) return "That agent is gone.";
    const refused = this.#own(() => this.d.profiles.setPicture(a.id, data));
    if (!refused) { this.#stamps.delete(a.id); this.#changed(); }
    return refused;
  }

  clearPicture(id: string): string | undefined {
    const a = this.find(id);
    if (!a || awayAgentOf(a.id)) return "That agent is gone.";
    this.#own(() => this.d.profiles.clearPicture(a.id));
    this.#stamps.delete(a.id);
    this.#changed();
    return undefined;
  }

  picture(id: string): EngineEvent | string {
    const got = this.d.profiles.picture(id);
    return got ? { ev: "agent.picture", id, mime: got.mime, data: got.data.toString("base64") } : "That agent has no picture.";
  }

  stopEvery(): string {
    const me = this.#actor(PERSON_CALLER), on = [...this.#on.keys()].flatMap((id) => this.find(id) ?? []);
    for (const a of on) this.#stop(a, me);
    return on.length ? `Stopped ${on.length} ${on.length === 1 ? "agent" : "agents"}.` : "No agent is on.";
  }

  save(fields: Omit<AgentProfile, "soul" | "id"> & { id?: string; soul?: string; team?: string; leader?: boolean }): Saved {
    const { team, leader, id, ...profile } = fields;
    const at = id === undefined ? undefined : this.find(id);
    if (id !== undefined && (at?.id !== id || awayAgentOf(id))) return { ok: false, error: "That agent is gone." };
    const own = id ?? randomUUID(), twin = this.#agents().find((a) => a.id !== own && same(a.name, profile.name));
    if (twin) return { ok: false, error: `There is already an agent called ${twin.name}.` };
    const before = at?.model, saved = this.#write({ ...profile, id: own });
    if (!saved.ok) return saved;
    if (profile.model && profile.model !== before) this.d.modelChosen?.(own, profile.model);
    if (team) this.d.teams.join(team, own, leader === true); else this.d.teams.leave(own);
    this.d.named?.(own, saved.value.name);
    this.conversationsChanged();
    return saved;
  }

  remove(id: string): AwaySaid {
    const found = this.find(id);
    if (!found || !this.#namedIds().has(found.id)) return no("That agent has nothing of its own to remove.");
    this.screen().act({ action: "stop", to: found.id });
    this.#forget(found.id);
    this.#changed();
    return yes(`${found.name} is removed.`);
  }

  taskAdd(team: string, t: { subject: string; body?: string; owner?: string; blockedBy?: number[] }): string {
    const owner = t.owner ? this.find(t.owner) : undefined;
    if (t.owner && !owner) return "That agent is gone.";
    const numbers = new Map(this.d.teams.tasks(team).map((x) => [x.number, x.id]));
    const task = this.#changeTasks(team, () => this.d.teams.addTask(team, { subject: t.subject.trim(), ...(t.body?.trim() ? { body: t.body.trim() } : {}), ...(owner ? { owner: owner.id } : {}), blockedBy: (t.blockedBy ?? []).flatMap((n) => numbers.get(n) ?? []) }));
    this.#record(team, { from: PERSON_NAME, to: owner?.name ?? team, kind: "task", text: `added task ${task.number}: ${task.subject}` });
    return `Task ${task.number} is on the ${team} team's list.`;
  }

  taskEdit(team: string, number: number, c: { subject?: string; body?: string; status?: TeamTask["status"]; owner?: string }): string | undefined {
    const owner = c.owner ? this.find(c.owner) : undefined;
    if (c.owner && !owner) return "That agent is gone.";
    const unowned = ({ owner: _owner, ...t }: TeamTask): TeamTask => t;
    const changed = this.#changeTasks(team, () => this.d.teams.changeTask(team, number, (t) => ({ ...(c.owner === "" ? unowned(t) : t), ...(owner ? { owner: owner.id } : {}), ...(c.subject?.trim() ? { subject: c.subject.trim() } : {}), ...(c.body !== undefined ? { body: c.body.trim() } : {}), ...(c.status ? { status: c.status } : {}) })));
    if (typeof changed === "string") return changed;
    this.#record(team, { from: PERSON_NAME, to: team, kind: "task", text: `task ${changed.number} ${changed.status}` });
    return undefined;
  }

  async receive(m: AwayMessage, computer: string | undefined): Promise<AwaySaid> {
    if (!computer || !this.d.away) return no(THROUGH_RELAY);
    if (!m.sender) return no(NEEDS_SENDER);
    const sender = await this.#sender(computer, m.sender, m.from), heard = heardKey(m, computer);
    if (heard && this.#heardLetters.has(heard)) return yes("That message is already here.");
    const asked = m.reply ? this.#askedOf(m.thread, computer, m.sender) : undefined;
    if (m.reply && !asked) return no(NOT_ASKED);
    const agent = asked ? this.find(asked.by) : this.find(m.to), chain = this.#chain(computer, sender, m.caps);
    if (!agent || awayAgentOf(agent.id)) return no(this.#unknown(m.to, []));
    const kind = m.kind ?? "message";
    const refused = this.#acceptFrom(chain, agent, kind, m.approved === true, m.text, m.thread);
    if (refused === ALREADY) return yes("That request is already settled.");
    if (refused) return no(refused);
    if (asked) { this.#threads.delete(asked.key); this.#letters.answered(m.thread!, computer, m.sender); }
    const team = m.team && !m.reply && agent.team === m.team ? { team: m.team, context: m.context ?? [] } : {};
    const message: AgentMessage = { from: sender.name, to: agent.name, text: m.text, thread: m.thread ?? thread(), hop: m.hop, reply: m.reply === true, sender: sender.id, ...(chain.length > 1 ? { caps: chain.slice(1).map((a) => a.id) } : {}), kind, ...(m.approved !== undefined ? { approved: m.approved } : {}), ...team };
    this.#record(agent.team, { from: sender.name, to: agent.name, kind: m.reply ? "answer" : kind, ...(m.text ? { text: m.text } : {}) });
    if (m.reply && m.team && sender.team === m.team) this.#inTeamConversation(sender, m.team, { to: agent.name, text: m.text, thread: message.thread, hop: m.hop, ...(message.caps ? { caps: message.caps } : {}) });
    const asleep = this.#deliver(agent, message);
    if (heard) this.#hear(heard);
    if (kind === "task_assignment") return yes(asleep ? `${agent.name} has the task. ${asleep}` : `${agent.name} has the task and is on.`);
    return yes(asleep ? `${agent.name} is off: ${asleep}` : `Sent to ${agent.name}.`);
  }

  #hear(key: string): void {
    const now = this.#now();
    for (const [old, at] of this.#heardLetters) if (now - at > LETTER_KEPT_MS) this.#heardLetters.delete(old);
    this.#heardLetters.set(key, now);
    for (const old of this.#heardLetters.keys()) { if (this.#heardLetters.size <= (this.d.answersKept ?? ANSWERS_KEPT)) break; this.#heardLetters.delete(old); }
    this.#keepNotes();
  }

  async remote(r: AwayRequest, computer: string | undefined): Promise<AwaySaid> {
    if (!computer || !this.d.away) return no(THROUGH_RELAY);
    const sender = await this.#sender(computer, r.sender, r.from), agent = this.find(r.to), chain = this.#chain(computer, sender, r.caps);
    if (!agent || awayAgentOf(agent.id)) return no(this.#unknown(r.to, []));
    if (r.action === "tasks" || r.action === "take" || r.action === "update" || r.action === "state") return this.#fromMember(sender, chain, r);
    if (r.action === "join") {
      if (agent.team && (agent.team !== r.team || this.d.teams.of(agent.team)?.leader !== sender.id)) return no(`${agent.name} is in the ${agent.team} team; only the person moves it, on its own computer.`);
      const there = this.d.teams.of(r.team!);
      if (there?.members.length && there.leader !== sender.id) return no(`The ${r.team} team on this computer ${there.leader ? `is led by ${this.find(there.leader)?.name ?? "another agent"}` : "has no leader"}; ${agent.name} joins it only from its own computer.`);
      if (!there?.members.length) this.d.teams.join(r.team!, sender.id, true, r.from);
      this.d.teams.join(r.team!, agent.id, false);
      this.#changed();
      this.#toldState.delete(agent.id);
      this.#tellLeader(this.find(agent.id)!);
      return yes(`${agent.name} joined the ${r.team} team, led by ${sender.name}.`);
    }
    if (r.action === "leave" && !agent.team) return no(`${agent.name} is in no team.`);
    if (!allows(chain, r.action === "wake" ? "wake" : "stop", agent)) return no(`${sender.name} may not ${r.action} ${agent.name}: only the person, or ${agent.name}'s own leader, can.`);
    const by: Actor = { name: sender.name, rights: chain, agent: sender };
    if (r.action === "wake") return yes(this.#wake(agent, by));
    if (r.action === "stop") return yes(this.#stop(agent, by));
    const team = agent.team!;
    this.d.teams.leave(agent.id);
    if (this.d.teams.of(team)?.members.every((id) => awayAgentOf(id))) this.d.teams.leave(sender.id);
    this.#changed();
    return yes(`${agent.name} left the ${team} team.`);
  }

  async teamMember(add: boolean, team: string, computer: string, agent: string): Promise<AwaySaid> {
    const leaderId = this.d.teams.of(team)?.leader;
    const leader = leaderId && !awayAgentOf(leaderId) ? this.find(leaderId) : undefined;
    if (!leader) return no(`The ${team} team needs a leader on this computer to have members on other computers.`);
    if (!this.d.away) return no(THROUGH_RELAY);
    const id = awayAgentId(computer, agent);
    if (add) {
      const there = (await this.#awayLists()).find((c) => c.id === computer), found = there?.items.find((a) => a.id === agent);
      if (!found) return no(`There is no such agent on ${there?.name ?? "that computer"}.`);
      this.d.teams.join(team, id, false, found.name);
    } else this.#computers = await this.d.away.names();
    const said = await this.d.away.request(computer, { to: agent, action: add ? "join" : "leave", ...onWireStamp(stampOf(asItself(leader))), team });
    if (!add || !said.ok) this.d.teams.leave(id);
    this.#changed();
    return said;
  }


  #fromMember(sender: NamedAgent, chain: NamedAgent[], r: AwayRequest): AwaySaid {
    if (!r.team || sender.team !== r.team) return no(`${sender.name} is not a member of the ${r.team} team.`);
    if (r.action === "state") { this.#heardAt.set(sender.id, ++this.#heard); this.#awayState.set(sender.id, r.state!); this.#changed(); return yes(`${sender.name} is ${r.state}.`); }
    const said = this.#taskAction({ name: sender.name, rights: chain, agent: sender }, { action: r.action as "tasks" | "take" | "update", ...(r.task ? { task: r.task } : {}), ...(r.status ? { status: r.status } : {}), ...(r.text ? { text: r.text } : {}) });
    return said instanceof Promise ? no("The task list answered late.") : said;
  }

  async #sender(computer: string, agent: string, name: string): Promise<NamedAgent> {
    this.#computers = await this.d.away!.names();
    const id = awayAgentId(computer, agent), known = this.#awayIds();
    if (!known.includes(id) && known.includes(awayAgentId(computer, name))) await this.#awayLists();
    this.d.teams.label(id, name);
    return this.find(id) ?? { id, name: awayName(name, this.#computers.get(computer)), soul: "" };
  }

  #acceptFrom(chain: NamedAgent[], agent: NamedAgent, kind: AgentMessageKind, approved: boolean, text: string, id: string | undefined): string | undefined | typeof ALREADY {
    const sender = chain[0]!, refused = `${sender.name} may not send ${agent.name} that: only ${agent.name}'s own leader or team can.`;
    if (kind === "task_assignment") return allows(chain, "assign", agent) ? undefined : refused;
    if (kind === "stop_request" || kind === "plan_approval_request") {
      const stop = kind === "stop_request";
      if (stop ? !allows(chain, "stop", agent) : !agent.leader || chain.some((a) => a.team !== agent.team)) return refused;
      if (id && this.#settled.has(id)) return ALREADY;
      this.#open({ id: id ?? thread(), kind: stop ? "stop" : "plan", from: sender.id, to: agent.id, ...(!stop && text ? { text } : {}) });
      return undefined;
    }
    const of = ANSWER_OF[kind];
    if (!of) return undefined;
    const ask = this.#asks.find((k) => k.id === id && k.kind === of && k.from === agent.id && k.to === sender.id);
    if (!ask) return id && this.#settled.get(id)?.kind === of ? ALREADY : refused;
    const accept = of === "plan" ? approved : kind === "stop_approved";
    this.#finish(ask, accept);
    if (ask.feed) this.#record(ask.feed.team, ask.feed.line);
    return undefined;
  }

  #finish(ask: Ask, accept: boolean): void {
    this.#settled.set(ask.id, { kind: ask.kind, accept });
    for (const old of this.#settled.keys()) { if (this.#settled.size <= SETTLED_KEPT) break; this.#settled.delete(old); }
    this.#setAsks(this.#asks.filter((k) => k.id !== ask.id));
  }

  #change(id: string, change: (k: Ask) => Ask): void { this.#setAsks(this.#asks.map((k) => (k.id === id ? change(k) : k))); }

  answer(agentId: string, accept: boolean, text?: string): string | Promise<string> {
    const target = this.find(agentId);
    return target ? this.#resolve(this.#actor(PERSON_CALLER), target, accept, text) : "That agent is gone.";
  }

  turnTook(id: string, qids: readonly string[]): void {
    for (const sent of this.#on.get(id)?.sent ?? []) if (qids.includes(sent.qid)) this.#begin(id, sent);
  }

  #begin(id: string, sent: Sent): void {
    if (sent.read) return;
    sent.read = true;
    this.#note(id, [sent.message], begun);
  }

  #note(id: string, messages: readonly AgentMessage[], as: (m: AgentMessage) => AgentMessage | undefined): void {
    const changes = new Map(messages.flatMap((m): [string, AgentMessage | undefined][] => (m.key ? [[m.key, as(m)]] : [])));
    try { this.d.profiles.settle(id, changes); } catch (error) { this.d.noted?.("what an agent still has to answer could not be kept", error); }
  }

  #keep(id: string, m: AgentMessage): AgentMessage {
    const mine = { ...m, held: thisProcess() };
    try { return this.d.profiles.post(id, mine)[0]!; } catch (error) {
      this.d.noted?.("a message to an agent could not be kept", error);
      return m;
    }
  }

  #takenUp(a: NamedAgent): AgentMessage[] {
    const all = this.d.profiles.hold(a.id), given = all.filter((m) => (m.tries ?? 0) >= MOST_TRIES);
    for (const m of given) this.#answer(a, m, GAVE_UP);
    this.#note(a.id, given, answered);
    return all.filter((m) => !given.includes(m));
  }

  leftUnread(id: string, qids: readonly string[]): void {
    const on = this.#on.get(id);
    if (on) this.#putBack(id, on, on.sent.filter((s) => qids.includes(s.qid)));
  }

  #putBack(id: string, on: On, sent: readonly Sent[]): void {
    const back = sent.map((s) => (s.read ? begun(s.message) : s.message));
    on.waiting.unshift(...back);
    on.returned = new Set(back.flatMap((m) => m.key ?? []));
    this.#note(id, back, (m) => m);
    on.sent = on.sent.filter((s) => !sent.includes(s));
  }

  engineReplaced(id: string): void {
    const on = this.#on.get(id), agent = this.find(id);
    if (!on || !agent) return;
    this.#putBack(id, on, on.sent);
    if (!on.run.busy()) this.#next(on, agent);
  }

  #next(on: On, a: NamedAgent, failed?: string): void {
    const tried = failed === undefined ? undefined : on.returned;
    if (tried) on.waiting = on.waiting.map((m) => (m.key && tried.has(m.key) ? { ...m, tries: (m.tries ?? 0) + 1 } : m));
    delete on.returned;
    const given = failed === undefined ? [] : on.waiting.filter((m) => (m.tries ?? 0) >= MOST_TRIES);
    on.waiting = on.waiting.filter((m) => !given.includes(m));
    for (const m of lastOfEach(given)) this.#answer(a, m, answerWords("", failed));
    this.#note(a.id, given, answered);
    const next = on.waiting.shift();
    if (next && this.#on.get(a.id) === on) this.#send(on, a, next);
  }

  turnEnded(id: string, text: string, failed?: string, stoppedByPerson = false): void {
    const on = this.#on.get(id), agent = this.find(id);
    if (!on || !agent) return;
    const read = on.sent.filter((s) => s.read).map((s) => s.message), asked = lastOfEach(read);
    on.sent = on.sent.filter((s) => !s.read);
    for (const message of asked) if (!stoppedByPerson || message.sender !== PERSON) this.#answer(agent, message, stoppedByPerson ? stoppedWords("person", text) : answerWords(text, failed));
    this.#note(id, read, answered);
    if (on.stopping) { this.#stop(agent); return; }
    if (on.sent.length) return;
    if (!stoppedByPerson) this.#next(on, agent, failed);
    if (on.borrowed && !on.sent.length && !on.waiting.length && this.#on.get(id) === on) this.#giveBack(id, on);
    this.#tellLeader(agent);
  }

  #giveBack(id: string, on: On): void {
    on.run.stop(false, "person");
    this.#on.delete(id);
    this.#changed();
  }

  stopAll(): void {
    this.#closing.abort();
    for (const [id, on] of this.#on) this.#halt(id, on, false, "closing");
  }

  resume(): void {
    for (const agent of this.members()) if (!awayAgentOf(agent.id) && this.d.profiles.resumes(agent.id)) this.#wake(agent, undefined, undefined, true);
    const open = this.#asks.filter((k) => (k.kind === "plan" ? this.find(k.from) !== undefined : this.#on.has(k.to) || awayAgentOf(k.to) !== undefined));
    if (this.#asks.length) this.#setAsks(open);
    if (this.d.away) this.#letters.start();
    this.#watch();
  }

  #running(id: string): boolean { return this.#conversationList().some((c) => c.id === id && c.running); }

  #pictureOf(a: NamedAgent): { picture?: string } {
    if (awayAgentOf(a.id)) return {};
    if (!this.#stamps.has(a.id)) this.#stamps.set(a.id, this.d.profiles.pictureStamp(a.id));
    const stamp = this.#stamps.get(a.id);
    return stamp ? { picture: stamp } : {};
  }

  #halt(id: string, on: On, byScreen: boolean, by: StoppedBy, stopper?: string): void {
    const agent = this.find(id), closing = by === "closing";
    on.run.stop(on.sent.length > 0 || (byScreen && on.run.busy()), by);
    this.#on.delete(id);
    const read = on.sent.filter((s) => s.read).map((s) => s.message), rest = [...on.sent.filter((s) => !s.read).map((s) => s.message), ...on.waiting];
    const left = closing ? (m: AgentMessage): AgentMessage => ({ ...letGoOf(m), resumes: true }) : letGoOf;
    this.#note(id, rest, left);
    this.#note(id, read, (m) => (m.reply && !closing ? undefined : { ...left(m), interrupted: true }));
    if (agent && !closing) for (const message of lastOfEach(read.filter((m) => !m.reply))) if (message.sender !== stopper) this.#answer(agent, message, `${stoppedWords(by, "")} ${ANSWERS_LATER}`);
  }

  #stateOf(a: NamedAgent): { on: boolean; busy: boolean; reachable?: false } {
    if (!awayAgentOf(a.id)) {
      const on = this.#on.get(a.id), running = this.#running(a.id);
      return { on: on !== undefined || running, busy: running || on?.run.busy() === true || (on?.sent.length ?? 0) > 0 };
    }
    const seen = this.#awayState.get(a.id) ?? UNREACHABLE;
    return { on: seen === "on" || seen === "working", busy: seen === "working", ...(seen === UNREACHABLE ? { reachable: false as const } : {}) };
  }

  presence(computer: string, up: boolean): Promise<void> {
    if (up) { this.#letters.reached(computer); return this.seedAway(computer); }
    for (const a of this.members()) if (awayAgentOf(a.id)?.computer === computer) this.#awayState.set(a.id, UNREACHABLE);
    this.#changed();
    return Promise.resolve();
  }

  async seedAway(computer?: string): Promise<void> {
    if (!this.#awayIds().some((id) => computer === undefined || LEGACY_AWAY.exec(id)![1] === computer) || !this.d.away) return;
    const asked = this.#heard, lists = await this.#awayLists();
    const members = this.members().filter((a) => { const at = awayAgentOf(a.id); return at && (computer === undefined || at.computer === computer) && (this.#heardAt.get(a.id) ?? 0) <= asked; });
    for (const m of members) {
      const at = awayAgentOf(m.id)!, there = lists.find((c) => c.id === at.computer), item = there?.reachable ? there.items.find((i) => i.id === at.id) : undefined;
      this.#awayState.set(m.id, item ? (item.busy ? "working" : item.on ? "on" : "off") : UNREACHABLE);
    }
    this.#changed();
  }

  #tellLeader(a: NamedAgent): void {
    const leader = a.team ? this.d.teams.of(a.team)?.leader : undefined, at = leader ? awayAgentOf(leader) : undefined;
    if (!at || !this.d.away) return;
    const { on, busy } = this.#stateOf(a), state: AgentState = busy ? "working" : on ? "on" : "off";
    if (this.#toldState.get(a.id) === state && !this.#statePushes.has(a.id)) return;
    this.#pushState(a.id, { computer: at.computer, to: at.id, action: "state", ...onWireStamp(stampOf(asItself(a))), team: a.team!, state });
  }

  #pushState(id: string, push: AwayRequest & { computer: string }): void {
    const line = this.#statePushes.get(id);
    if (line) { line.next = push; return; }
    const started = { next: push };
    this.#statePushes.set(id, started);
    this.#sendStates(id, started).catch((error: unknown) => { this.d.noted?.("a team member's state could not be sent to its leader", error); });
  }

  async #sendStates(id: string, line: { next?: AwayRequest & { computer: string } }): Promise<void> {
    const waits = this.d.stateRetryMs ?? STATE_RETRY_MS;
    try {
      for (let push = line.next, tries = 0; push && !this.#closing.signal.aborted; push = line.next) {
        line.next = undefined;
        const { computer, ...request } = push;
        const said = await this.d.away!.request(computer, request);
        if (said.ok) { this.#toldState.set(id, request.state!); tries = 0; continue; }
        if (!lostOnTheWay(said) || tries >= waits.length) { tries = 0; continue; }
        line.next ??= push;
        await (this.d.pause ?? pauseFor)(waits[tries++]!, this.#closing.signal);
      }
    } finally { this.#statePushes.delete(id); }
  }

  #actor(c: Caller): Actor {
    const agent = c.id === undefined ? undefined : this.find(c.id) ?? { id: c.id, name: UNTITLED, soul: "" };
    return { name: agent?.name ?? PERSON_NAME, rights: c.person || !agent ? "person" : [agent], ...(agent ? { agent } : {}), ...(c.folder ? { folder: c.folder } : {}) };
  }

  #act(me: Actor, given: AgentRequest): string | Promise<string> {
    const r = given.to === undefined ? given : { ...given, to: asListed(given.to) };
    const to = r.to ?? "", at = to.toLowerCase().lastIndexOf(ON_COMPUTER);
    if (!this.d.away || at < 0) return this.#actOn(me, r);
    return this.d.away.here().then((here) => this.#actOn(me, here !== undefined && same(to.slice(at + ON_COMPUTER.length), here) ? { ...r, to: to.slice(0, at) } : r));
  }

  #actOn(me: Actor, r: AgentRequest): string | Promise<string> {
    if (r.action === "list") return this.d.away ? Promise.all([this.#awayLists(), this.d.away.here()]).then(([away, here]) => this.#listText(away, here)) : this.#listText([]);
    if (r.action === "plan") return this.#plan(me, r.text ?? "", r.mode);
    if (r.action === "tasks" || r.action === "add" || r.action === "take" || r.action === "update") { const said = this.#taskAction(me, r); return said instanceof Promise ? said.then((x) => x.msg) : said.msg; }
    if (r.action === "spawn") return this.#spawn(me, r.to ?? "", r.text ?? "", r.mode, r.model, r.effort);
    const named = r.action === "message" ? this.find(r.to ?? "") : this.find(r.to ?? "");
    if (r.action === "message" && named && awayAgentOf(named.id)) return this.#tellAway(me, named, r.text ?? "", r.mode);
    const answering = r.action === "message" ? this.#answering(me, named) : undefined;
    if (answering) return this.#sayInThread(me, named!, answering, r.text ?? "");
    if (r.action === "message") return this.d.away && !this.#here(r.to ?? "") ? this.#messageAway(me, r.to ?? "", r.text ?? "", r.mode) : this.#message(me, r.to ?? "", r.text ?? "", r.mode, []);
    const target = named;
    if (target && r.action === "wake" && r.text && !awayAgentOf(target.id)) return this.#message(me, target.name, r.text, r.mode, []);
    const paths = !target && me.agent && (r.action === "approve" || r.action === "refuse") ? this.d.memory?.(me.agent.id) : undefined;
    if (paths && pendingNotes(paths).some((n) => n.id === r.to && n.scope === "team")) return this.#decideNote(me.rights === "person" ? { ...me, rights: [me.agent!] } : me, paths, r.to!, r.action === "approve", new Date().toISOString().slice(0, 10));
    if (!target) return (r.action === "wake" || r.action === "stop") && this.d.away && !me.screen ? this.#actFound(me, { ...r, action: r.action }) : this.#unknown(r.to ?? "", []);
    if (r.action === "approve" || r.action === "refuse") return this.#resolve(me, target, r.action === "approve", r.text, r.mode);
    if (!allows(me.rights, r.action === "close" ? "stop" : r.action, target)) return mayNot(me, r.action, target);
    const there = awayAgentOf(target.id);
    if (there) return this.#actAway(me, target, there, r);
    if (r.action === "wake") return this.#wake(target, me, r.mode);
    if (r.action === "assign") return this.#assign(me, target, r.text ?? "", r.mode);
    if (r.action === "close") return this.#close(me, target, r.mode);
    if (me.rights !== "person" && selfOf(me)?.id === target.id) return this.#stopAfterTurn(target);
    return me.rights === "person" ? this.#stop(target, me, r.mode) : this.#askStop(me, target, r.mode);
  }

  #answering(me: Actor, to: NamedAgent | undefined): { on: On; asked: AgentMessage } | undefined {
    const on = me.agent && to ? this.#on.get(me.agent.id) : undefined, asked = to && on?.sent.findLast((s) => s.message.sender === to.id || same(s.message.from, to.name))?.message;
    return on && asked ? { on, asked } : undefined;
  }

  #sayInThread(me: Actor, to: NamedAgent, { on, asked }: { on: On; asked: AgentMessage }, text: string): string {
    if (!asked.reply) { this.#answerNow(me.agent!, on, asked, text); return `Sent to ${to.name}.`; }
    const hop = asked.hop + 1;
    if (hop >= AGENT_MOST_HOPS) return tooManyHops(to.name, me.name);
    this.#record(to.team ?? me.agent?.team, { from: me.name, to: to.name, kind: "message", text });
    return this.#deliver(to, { from: me.name, to: to.name, text, thread: asked.thread, hop, reply: false, sender: me.agent!.id }) ?? `Sent to ${to.name}.`;
  }

  #answerNow(agent: NamedAgent, on: On, asked: AgentMessage, text: string): void {
    const done = on.sent.filter((s) => s.message.sender === asked.sender && s.message.from === asked.from);
    on.sent = on.sent.filter((s) => !done.includes(s));
    this.#answer(agent, asked, text);
    this.#note(agent.id, done.map((s) => s.message), answered);
  }

  #answer(agent: NamedAgent, asked: AgentMessage, text: string): void {
    if (!ANSWERED_KINDS.has(asked.kind ?? "message")) return;
    const answer = answerFor(asked, agent.reply ?? "answer", text);
    if (!answer) return;
    this.#record(asked.team ?? agent.team, { from: agent.name, to: answer.to, kind: "answer", text });
    if (asked.team) this.#inTeamConversation(agent, asked.team, { to: answer.to, text, thread: asked.thread, hop: answer.hop, ...(asked.caps?.length ? { caps: asked.caps } : {}) });
    if (answer.to === PERSON_NAME) { this.d.host.toPerson(`${agent.name} answered: ${text}`); return; }
    const to = (answer.reply && asked.sender ? this.find(asked.sender) : undefined) ?? this.find(answer.to);
    const reply: AgentMessage = { ...answer, ...(to ? { to: to.name } : {}), sender: agent.id, ...(asked.caps?.length ? { caps: asked.caps } : {}), ...(asked.team ? { team: asked.team } : {}) };
    if (to) { this.#deliver(to, reply); return; }
    if (this.d.away) void this.#answerAway(reply, asked);
  }

  #inTeamConversation(from: NamedAgent, team: string, answer: { to: string; text: string; thread: string; hop: number; caps?: string[] }): void {
    if (!this.#homeOf(team)) return;
    const ids = this.d.teams.of(team)?.members ?? [], text = answer.text;
    const named = mentioned(text, this.members().filter((a) => ids.includes(a.id) && a.id !== from.id && !same(a.name, answer.to)));
    this.#said(team, from.name, text, named);
    if (answer.hop >= AGENT_MOST_HOPS) return;
    for (const a of named) {
      this.#record(team, { from: from.name, to: a.name, kind: "message", text });
      this.#deliver(a, { from: from.name, to: a.name, text, thread: answer.thread, hop: answer.hop + 1, reply: false, sender: from.id, kind: "message", team, ...(answer.caps?.length ? { caps: answer.caps } : {}) });
    }
  }

  #homeOf(team: string): boolean { const leader = this.d.teams.of(team)?.leader; return !leader || !awayAgentOf(leader); }

  #said(team: string, from: string, text: string, named: readonly NamedAgent[]): void {
    const line: TeamSaid = { at: Date.now(), from, text, ...(named.length ? { mentions: named.map((a) => a.name) } : {}) };
    this.d.teams.say(team, line);
    this.d.say({ ev: "team.conversation", team, id: teamConversationId(team), items: [line], added: true });
  }

  #here(to: string): boolean { return this.find(to) !== undefined || teamsOf(this.members()).some((t) => same(t.name, to)); }


  #agents(): NamedAgent[] { const named = this.#namedIds(); return this.members().filter((a) => named.has(a.id) || a.team !== undefined); }

  #now(): number { return this.d.now?.() ?? Date.now(); }

  #askedOf(id: string | undefined, computer: string, sender: string): Asked | undefined {
    const key = id ? askedKey(id, computer, sender) : undefined, asked = key ? this.#threads.get(key) : undefined;
    if (!key || !asked) return undefined;
    if (this.#now() - asked.at > ANSWER_KEPT_MS) { this.#threads.delete(key); return undefined; }
    return { ...asked, key };
  }

  #remember(id: string, by: string, computer: string, agent: string): void {
    const now = this.#now();
    for (const [key, asked] of this.#threads) if (now - asked.at > ANSWER_KEPT_MS) this.#threads.delete(key);
    this.#threads.set(askedKey(id, computer, agent), { by, at: now });
    for (const old of this.#threads.keys()) { if (this.#threads.size <= (this.d.answersKept ?? ANSWERS_KEPT)) break; this.#threads.delete(old); }
    this.#keepNotes();
  }

  #listText(away: readonly AwayComputer[], computer?: string): string {
    const { items, teams } = this.view();
    const where = (a: AgentView): string => (computer && !awayAgentOf(a.id) ? ` on ${computer}` : "");
    const here = items.map((a) => `${a.name}${where(a)}${a.team ? ` (${a.leader ? "leader of" : "in"} ${a.team})` : ""}: ${stateOf(a)}`);
    const there = away.flatMap((c) => (c.items.length ? c.items.map((a) => `${a.name} on ${c.name}: ${c.reachable ? stateOf(a) : NOT_REACHABLE}`) : c.reachable ? [] : [`${c.name}: ${NOT_REACHABLE}`]));
    if (!here.length && !there.length) return "There are no other agents yet.";
    return `${[...here, ...there].join("\n")}${teams.length ? `\nTeams: ${teams.map((t) => `${t.name} (${t.members.join(", ")})`).join("; ")}` : ""}`;
  }

  #unknown(name: string, away: readonly AwayComputer[]): string {
    const members = this.members(), listed = new Set(members.map((a) => a.id));
    const names = [...members.map((a) => a.name), ...away.flatMap((c) => c.items.filter((a) => !listed.has(awayAgentId(c.id, a.id))).map((a) => `${a.name} on ${c.name}`))];
    return `There is no agent or team called ${name}.${names.length ? ` The agents are: ${names.join(", ")}.` : " There are no agents yet."}`;
  }

  async #awayLists(): Promise<AwayComputer[]> {
    const lists = await this.d.away!.list();
    this.#computers = new Map([...this.#computers, ...lists.map((c): [string, string] => [c.id, c.name])]);
    this.#carryOver(lists);
    return lists.map((c) => {
      if (c.reachable) { this.#seenAway.set(c.id, c.items); return c; }
      return { ...c, items: this.#seenAway.get(c.id) ?? [] };
    });
  }

  #awayIds(): string[] { return this.d.teams.names().flatMap((name) => this.d.teams.of(name)!.members.filter((id) => LEGACY_AWAY.test(id))); }

  #carryOver(lists: readonly AwayComputer[]): void {
    let moved = false;
    for (const id of this.#awayIds()) {
      const [, computer, old] = LEGACY_AWAY.exec(id)!, there = lists.find((c) => c.id === computer && c.reachable);
      const named = there && !there.items.some((a) => a.id === old) ? there.items.filter((a) => a.name === old) : [];
      if (named.length !== 1) continue;
      this.d.teams.replaceMember(id, awayAgentId(computer!, named[0]!.id), named[0]!.name);
      moved = true;
    }
    if (moved) this.#changed();
  }

  async #findAway(to: string): Promise<{ computer: AwayComputer; name: string; id: string } | AwayComputer[]> {
    const away = await this.#awayLists();
    const named = /^(.+?) on (.+)$/i.exec(to.trim());
    const computer = named ? away.find((c) => same(c.name, named[2]!)) : undefined;
    const there = computer?.items.find((a) => same(a.name, named![1]!));
    if (computer && there) return { computer, name: there.name, id: there.id };
    const found = away.flatMap((c) => c.items.filter((a) => same(a.name, to)).map((a) => ({ computer: c, name: a.name, id: a.id })));
    return found.length === 1 ? found[0]! : away;
  }

  async #messageAway(me: Actor, to: string, text: string, mode?: AgentRequest["mode"]): Promise<string> {
    const found = await this.#findAway(to);
    if (Array.isArray(found)) return this.#message(me, to, text, mode, found);
    const name = `${found.name} on ${found.computer.name}`, talk = this.#answering(me, { id: awayAgentId(found.computer.id, found.id), name, soul: "" });
    if (talk && !talk.asked.reply) { this.#answerNow(me.agent!, talk.on, talk.asked, text); return `Sent to ${name}.`; }
    const hop = (talk?.asked.hop ?? 0) + 1;
    if (hop >= AGENT_MOST_HOPS) return tooManyHops(name, me.name);
    if (this.#alreadyWaits(me, found.computer.id, found.id, text)) return alreadyThere(name);
    this.#record(me.agent?.team, { from: me.name, to: name, kind: "message", text, ...(mode ? { mode } : {}) });
    const id = thread();
    if (me.agent) this.#remember(id, me.agent.id, found.computer.id, found.id);
    return (await this.#post(found.computer.id, name, me.agent?.id, { to: found.id, ...onWireStamp(stampOf(me)), thread: id, text, hop })).msg;
  }

  async #answerAway(reply: AgentMessage, asked: AgentMessage): Promise<void> {
    const at = asked.sender && reply.to === asked.from ? awayAgentOf(asked.sender) : undefined;
    const found = at ? { computer: { id: at.computer }, id: at.id } : await this.#findAway(reply.to);
    if (!Array.isArray(found)) await this.#post(found.computer.id, reply.to, reply.sender, { to: found.id, ...onWireStamp(reply), thread: reply.thread, text: reply.text, ...(reply.reply ? { reply: true as const } : {}), hop: reply.hop, ...(reply.team ? { team: reply.team } : {}) });
  }

  #alreadyWaits(me: Actor, computer: string, agent: string, text: string): boolean { return me.agent !== undefined && this.#letters.waits(me.agent.id, computer, agent, text); }

  async #post(computer: string, name: string, by: string | undefined, message: AwayMessage): Promise<AwaySaid> {
    const said = await this.#letters.send({ computer, agent: message.to, name, ...(by ? { by } : {}), at: this.#now(), message });
    return lostOnTheWay(said) ? { ...said, msg: `${said.msg}${KEPT_FOR_LATER}` } : said;
  }

  async #actFound(me: Actor, r: AgentRequest & { action: "wake" | "stop" }): Promise<string> {
    const found = await this.#findAway(r.to ?? "");
    if (Array.isArray(found)) return this.#unknown(r.to ?? "", found);
    const there = { computer: found.computer.id, id: found.id }, target: NamedAgent = { id: awayAgentId(there.computer, there.id), name: awayName(found.name, found.computer.name), soul: "" };
    return allows(me.rights, r.action, target) ? this.#actAway(me, target, there, r) : mayNot(me, r.action, target);
  }

  async #actAway(me: Actor, a: NamedAgent, there: { computer: string; id: string }, r: AgentRequest): Promise<string> {
    const request = (action: AwayRequest["action"]): Promise<AwaySaid> => this.d.away ? this.d.away.request(there.computer, { to: there.id, action, ...onWireStamp(stampOf(me)) }) : Promise.resolve(no(THROUGH_RELAY));
    const mode = r.mode ? { mode: r.mode } : {};
    if (r.action === "wake" || (r.action === "stop" && me.rights === "person")) {
      const said = await request(r.action);
      this.#record(a.team, { from: me.name, to: a.name, kind: r.action, ...mode, text: said.ok ? said.msg : `refused: ${said.msg}` });
      return said.msg;
    }
    if (r.action === "stop") return this.#askStop(me, a, r.mode);
    if (r.action === "close") {
      const stopped = await request("stop"), left = await request("leave");
      if (left.ok) { this.d.teams.leave(a.id); this.#changed(); }
      return `${stopped.msg} ${left.msg}`;
    }
    const task = a.team ? this.#changeTasks(a.team, () => this.d.teams.addTask(a.team!, { subject: r.text ?? "", owner: a.id })) : undefined;
    const text = task ? `Task ${task.number}: ${r.text}` : r.text ?? "";
    this.#record(a.team, { from: me.name, to: a.name, kind: "task_assignment", text, ...mode });
    const said = await this.#sendAway(a, this.#outgoing(me, a, { kind: "task_assignment", text, thread: thread() }));
    return said.ok && task ? `${a.name} has task ${task.number}. ${said.msg}` : said.msg;
  }

  async #tellAway(me: Actor, a: NamedAgent, text: string, mode?: AgentRequest["mode"]): Promise<string> {
    const there = awayAgentOf(a.id)!;
    if (this.#alreadyWaits(me, there.computer, there.id, text)) return alreadyThere(a.name);
    this.#record(a.team ?? me.agent?.team, { from: me.name, to: a.name, kind: "message", text, ...(mode ? { mode } : {}) });
    return (await this.#sendAway(a, this.#outgoing(me, a, { kind: "message", text, thread: thread() }))).msg;
  }

  #sendAway(a: NamedAgent, m: AgentMessage): Promise<AwaySaid> {
    const there = awayAgentOf(a.id)!;
    if (!this.d.away) return Promise.resolve(no(THROUGH_RELAY));
    if (m.thread && m.sender && !m.reply) this.#remember(m.thread, m.sender, there.computer, there.id);
    const message: AwayMessage = { to: there.id, ...onWireStamp(m), ...(m.thread ? { thread: m.thread } : {}), text: m.text, hop: m.hop, ...(m.reply ? { reply: true as const } : {}), ...(m.kind && m.kind !== "message" ? { kind: m.kind } : {}), ...(m.approved !== undefined ? { approved: m.approved } : {}), ...(m.team ? { team: m.team, ...(m.reply ? {} : { context: this.#contextFor(m.team, m) }) } : {}) };
    if (m.reply || ANSWERED_KINDS.has(m.kind ?? "message")) return this.#post(there.computer, a.name, m.sender, message);
    return this.#watchReach(a, this.d.away.message(there.computer, message));
  }

  async #watchReach(a: NamedAgent, sent: Promise<AwaySaid>): Promise<AwaySaid> {
    const said = await sent;
    if (lostOnTheWay(said)) { this.#awayState.set(a.id, UNREACHABLE); this.#changed(); }
    return said;
  }

  #settle(by: Actor | undefined, a: NamedAgent): NamedAgent {
    if (a.folder || !by?.folder || awayAgentOf(a.id) || a.id === by.agent?.id) return a;
    const { team: _team, leader: _leader, ...profile } = a;
    const saved = this.#write({ ...profile, folder: by.folder });
    return saved.ok ? { ...a, folder: saved.value.folder! } : a;
  }

  #wake(found: NamedAgent, by?: Actor, mode?: AgentRequest["mode"], borrowed = false): string {
    const had = this.#on.get(found.id);
    if (had) { if (!borrowed) delete had.borrowed; return `${found.name} is already on.`; }
    const a = this.#settle(by, found);
    const run = this.d.host.start(a);
    if (typeof run === "string") return run;
    this.#on.set(a.id, { run, sent: [], waiting: [], planning: a.plan === true, stopping: false, ...(borrowed ? { borrowed: true as const } : {}) });
    this.#tellLeader(a);
    if (by) this.#record(a.team, { from: by.name, to: a.name, kind: "wake", ...(mode ? { mode } : {}) });
    for (const m of this.#takenUp(a)) this.#place(a, m);
    const on = this.#on.get(a.id);
    if (borrowed && on && !on.sent.length && !on.waiting.length) this.#giveBack(a.id, on);
    this.#changed();
    return `${a.name} is on.`;
  }

  #stop(a: NamedAgent, by?: Actor, mode?: AgentRequest["mode"]): string {
    const on = this.#on.get(a.id);
    if (!on) {
      const said = this.#cancelTurn(a.id, "agent");
      if (by && said.endsWith(" is off.")) this.#record(a.team, { from: by.name, to: a.name, kind: "stop", ...(mode ? { mode } : {}) });
      return said;
    }
    this.#halt(a.id, on, by?.screen === true, by?.agent && by.rights !== "person" ? { name: by.name } : by ? "person" : { name: a.name }, by && senderOf(by));
    this.#setAsks(this.#asks.filter((k) => k.from !== a.id && k.to !== a.id));
    this.#tellLeader(a);
    if (by) this.#record(a.team, { from: by.name, to: a.name, kind: "stop", ...(mode ? { mode } : {}) });
    this.#changed();
    return `${a.name} is off.`;
  }

  #stopAfterTurn(a: NamedAgent): string {
    const on = this.#on.get(a.id);
    if (!on) return `${a.name} is already off.`;
    on.stopping = true;
    return "You stop when this turn ends.";
  }

  #askStop(me: Actor, a: NamedAgent, mode?: AgentRequest["mode"]): string | Promise<string> {
    if (!this.#on.has(a.id) && !awayAgentOf(a.id)) return `${a.name} is already off.`;
    const author = authorOf(me, a);
    if (!author) return "Only an agent asks another agent to stop.";
    if (this.#asks.some((k) => k.kind === "stop" && k.from === author.id && k.to === a.id && !k.unconfirmed)) return `${a.name} has not answered your stop request yet.`;
    return this.#request(me, a, { id: thread(), kind: "stop", from: author.id, to: a.id }, { kind: "stop_request", text: "" }, `Asked ${a.name} to stop; ${a.name} answers with approve or refuse.`, mode, author);
  }

  #request(me: Actor, to: NamedAgent, ask: Ask, m: Omit<Outgoing, "thread">, done: string, mode?: AgentRequest["mode"], as?: NamedAgent): string | Promise<string> {
    this.#open(ask);
    if (!awayAgentOf(to.id)) { this.#tell(me, to, { ...m, thread: ask.id }, mode, as); return done; }
    const out = this.#outgoing(me, to, { ...m, thread: ask.id }, as), team = m.team ?? to.team ?? me.agent?.team;
    const line: Omit<TeamFeedLine, "at"> = { from: out.from, to: to.name, kind: m.kind ?? "message", ...(mode ? { mode } : {}), ...(m.text ? { text: m.text } : {}) };
    return this.#sendAway(to, out).then((said) => {
      if (said.ok) { this.#record(team, line); return done; }
      if (lostOnTheWay(said)) { this.#change(ask.id, (k) => ({ ...k, unconfirmed: true, feed: { ...(team ? { team } : {}), line } })); return `${said.msg} The request stays open until ${to.name} answers or you ask again.`; }
      this.#setAsks(this.#asks.filter((k) => k.id !== ask.id));
      return said.msg;
    });
  }

  #assign(me: Actor, a: NamedAgent, text: string, mode?: AgentRequest["mode"]): string {
    const task = a.team ? this.#changeTasks(a.team, () => this.d.teams.addTask(a.team!, { subject: text, owner: a.id })) : undefined;
    const asleep = this.#tell(me, a, { kind: "task_assignment", text: task ? `Task ${task.number}: ${text}` : text, thread: thread() }, mode);
    const what = task ? `task ${task.number}` : "the task";
    return asleep ? `${a.name} has ${what}. ${asleep}` : `${a.name} has ${what} and is on.`;
  }

  #spawn(me: Actor, name: string, text: string, mode?: AgentRequest["mode"], model?: string, effort?: Effort): string {
    const own = selfOf(me);
    if (!own) return "Only an agent spawns a helper.";
    if (own.team && !own.leader) return `Only a team's leader spawns a member; ${me.name} leads no team.`;
    const twin = this.find(name);
    if (twin) return `There is already an agent called ${twin.name}.`;
    const formed = own.team ? undefined : this.#formTeam(own);
    const team = own.team ?? formed;
    if (!team) return `${me.name} could not form a team.`;
    const saved = this.save({ name, soul: spawnedSoul(team, me.name), team, ...(me.folder ? { folder: me.folder } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}) });
    if (!saved.ok) return saved.error;
    const agent = this.find(saved.value.id)!;
    return `${formed ? `The ${team} team is formed, led by ${me.name}. ` : ""}${agent.name} joined the ${team} team. ${this.#assign(me, agent, text, mode)}`;
  }

  #formTeam(leader: NamedAgent): string | undefined {
    const base = validTeam(leader.name);
    let name = base;
    for (let n = 2; this.d.teams.of(name)?.members.length; n++) name = `${base.slice(0, TEAM_NAME_MOST - `-${n}`.length)}-${n}`;
    const refused = this.d.teams.join(name, leader.id, true);
    if (refused) return undefined;
    this.#changed();
    return name;
  }








  #close(me: Actor, a: NamedAgent, mode?: AgentRequest["mode"]): string {
    const team = a.team;
    this.#stop(a, me, mode);
    this.d.teams.leave(a.id);
    this.#changed();
    return `${a.name} is off${team ? ` and left the ${team} team` : ""}.`;
  }

  #plan(me: Actor, text: string, mode?: AgentRequest["mode"]): string | Promise<string> {
    if (!me.agent) return "Only an agent sends a plan for approval.";
    const leader = this.#leaderOf(me.agent), who = leader?.name ?? "the person", done = `Your plan went to ${who}. Change no files until ${who} approves it.`;
    const ask: Ask = { id: thread(), kind: "plan", from: me.agent.id, to: leader?.id ?? PERSON, ...(text ? { text } : {}) };
    if (leader) return this.#request(me, leader, ask, { kind: "plan_approval_request", text }, done, mode);
    this.#open(ask);
    this.#record(me.agent.team, { from: me.name, to: PERSON_NAME, kind: "plan_approval_request", text, ...(mode ? { mode } : {}) });
    return done;
  }

  #resolve(me: Actor, from: NamedAgent, accept: boolean, text?: string, mode?: AgentRequest["mode"]): string | Promise<string> {
    const ask = this.#asks.find((k) => k.from === from.id && (k.to === selfOf(me)?.id || (me.rights === "person" && (k.to === PERSON || k.kind === "plan"))));
    if (!ask) return `Nothing from ${from.name} waits for your answer.`;
    if (ask.sending) return ask.sending;
    const decision = ask.answered ?? { accept, text: text ?? "" }, plan = ask.kind === "plan";
    const reply: Outgoing = { ...(plan ? { kind: "plan_approval_response", approved: decision.accept } : { kind: decision.accept ? "stop_approved" : "stop_refused" }), text: decision.text, thread: ask.id };
    const said = plan ? `${from.name}'s plan is ${decision.accept ? "approved" : "refused"}.` : decision.accept ? `You approved ${from.name}'s stop; you stop when this turn ends.` : `You refused ${from.name}'s stop.`;
    const done = (): string => {
      this.#finish(ask, decision.accept);
      const on = plan ? undefined : this.#on.get(ask.to);
      if (on && decision.accept) on.stopping = true;
      return said;
    };
    const there = awayAgentOf(from.id);
    if (!there) { const settled = done(); this.#tell(me, from, reply, mode); return settled; }
    const out = this.#outgoing(me, from, reply);
    const sending = this.#sendAway(from, out).then((sent) => {
      if (sent.ok) {
        this.#record(from.team ?? me.agent?.team, { from: out.from, to: from.name, kind: reply.kind!, ...(mode ? { mode } : {}), ...(decision.text ? { text: decision.text } : {}) });
        return done();
      }
      if (lostOnTheWay(sent)) { this.#change(ask.id, ({ sending: _s, ...k }) => k); return `${sent.msg} The request from ${from.name} stays open; answer again when ${this.#computers.get(there.computer) ?? "that computer"} is reachable.`; }
      this.#setAsks(this.#asks.filter((k) => k.id !== ask.id));
      return sent.msg;
    });
    this.#change(ask.id, (k) => ({ ...k, answered: decision, sending }));
    return sending;
  }

  #leaderOf(a: NamedAgent): NamedAgent | undefined {
    const leader = a.team ? this.d.teams.of(a.team)?.leader : undefined;
    return leader && leader !== a.id ? this.find(leader) : undefined;
  }

  #message(me: Actor, to: string, text: string, mode: AgentRequest["mode"], away: readonly AwayComputer[]): string {
    const agent = this.find(to);
    if (agent) {
      if (this.#holds(agent, me, text)) return alreadyThere(agent.name);
      const asleep = this.#tell(me, agent, { kind: "message", text, thread: thread() }, mode);
      return asleep ? `${agent.name} is off: ${asleep}` : `Sent to ${agent.name}.`;
    }
    const team = teamsOf(this.members()).find((t) => same(t.name, to));
    if (!team) return this.#unknown(to, away);
    const id = thread(), members = team.members.map((name) => this.find(name)!);
    this.#said(team.name, me.name, text, mentioned(text, members));
    for (const a of members) this.#tell(me, a, { kind: "message", text, thread: id, team: team.name }, mode);
    return `Sent to the ${team.name} team: ${team.members.join(", ")}.`;
  }

  #holds(agent: NamedAgent, me: Actor, text: string): boolean {
    const on = me.agent ? this.#on.get(agent.id) : undefined, sender = senderOf(me);
    return on !== undefined && [...on.sent.map((s) => s.message), ...on.waiting].some((m) => m.sender === sender && !m.reply && (m.kind ?? "message") === "message" && m.text === text);
  }

  #taskAction(me: Actor, r: AgentRequest): AwaySaid | Promise<AwaySaid> {
    const named = r.to ? this.find(r.to) : undefined;
    const team = r.action === "tasks" && r.to && !named ? teamsOf(this.members()).find((t) => same(t.name, r.to!))?.name : me.agent?.team ?? named?.team;
    if (!team) return no(me.agent ? `${me.name} is in no team; a task list belongs to a team.` : "Name the team, such as {\"action\":\"tasks\",\"to\":\"web\"}.");
    const leader = this.d.teams.of(team)?.leader, at = leader ? awayAgentOf(leader) : undefined;
    if ((r.action === "take" || r.action === "update") && me.rights !== "person" && !selfOf(me)) return no(r.action === "take" ? "Only an agent takes a task." : `Only its owner, the ${team} team's leader or the person can change task ${r.task}.`);
    if (at && r.action !== "add") return this.#taskAway(me, team, at, r);
    if (r.action === "tasks") return yes(`${this.#taskList(team)}${this.#notesWaiting(me, team)}`);
    if (r.action === "add") {
      const [subject, ...body] = (r.text ?? "").split("\n");
      const numbers = new Map(this.d.teams.tasks(team).map((t) => [t.number, t.id]));
      const task = this.#changeTasks(team, () => this.d.teams.addTask(team, { subject: subject!.trim(), ...(body.join("\n").trim() ? { body: body.join("\n").trim() } : {}), ...(named ? { owner: named.id } : {}), blockedBy: (r.after ?? []).flatMap((n) => numbers.get(n) ?? []) }));
      this.#record(team, { from: me.name, to: named?.name ?? team, kind: "task", text: `added task ${task.number}: ${task.subject}`, ...(r.mode ? { mode: r.mode } : {}) });
      return yes(`Task ${task.number} is on the ${team} team's list.`);
    }
    const changed = this.#changeTasks(team, () => this.d.teams.changeTask(team, r.task!, (t, all) => (r.action === "take" ? this.#take(me, t, all) : this.#update(me, team, t, r, named))));
    if (typeof changed === "string") return no(changed);
    this.#record(team, { from: me.name, to: team, kind: "task", text: `task ${changed.number} ${changed.status}`, ...(r.mode ? { mode: r.mode } : {}) });
    if (r.action === "take") return yes(`You have task ${changed.number}.`);
    return yes(`Task ${changed.number} is ${changed.status}${named ? `, ${named.name}'s` : ""}.`);
  }

  #taskAway(me: Actor, team: string, at: { computer: string; id: string }, r: AgentRequest): Promise<AwaySaid> {
    if (!this.d.away) return Promise.resolve(no(THROUGH_RELAY));
    return this.d.away.request(at.computer, { to: at.id, action: r.action as "tasks" | "take" | "update", ...onWireStamp(stampOf(me)), team, ...(r.task ? { task: r.task } : {}), ...(r.status ? { status: r.status } : {}), ...(r.text ? { text: r.text } : {}) });
  }

  #take(me: Actor, t: TeamTask, all: readonly TeamTask[]): TeamTask | string {
    const own = selfOf(me);
    if (!own) return "Only an agent takes a task.";
    if (t.owner && t.owner !== own.id) return `Task ${t.number} belongs to ${this.find(t.owner)?.name ?? "another agent"}.`;
    if (t.status !== "pending") return `Task ${t.number} is ${t.status}.`;
    if (!isReady(t, all)) return `Task ${t.number} waits on ${t.blockedBy.map((id) => `task ${all.find((o) => o.id === id)?.number}`).join(", ")}.`;
    return { ...t, owner: own.id, status: "in_progress" };
  }

  #update(me: Actor, team: string, t: TeamTask, r: AgentRequest, owner?: NamedAgent): TeamTask | string {
    const own = selfOf(me)?.id, may = me.rights === "person" || (own !== undefined && (own === t.owner || this.d.teams.of(team)?.leader === own));
    if (!may) return `Only ${t.owner ? `${this.find(t.owner)?.name ?? "its owner"}, ` : ""}the ${team} team's leader or the person can change task ${t.number}.`;
    return { ...t, ...(r.status ? { status: r.status } : {}), ...(owner ? { owner: owner.id } : {}), ...(r.text ? { body: r.text } : {}) };
  }

  #taskList(team: string): string {
    const items = this.tasks(team).filter((t) => t.status !== "deleted");
    if (!items.length) return `The ${team} team has no tasks yet.`;
    return items.map((t) => `${t.number}. ${t.subject} (${[t.status, ...(t.ready ? ["ready"] : []), ...(t.owner ? [this.find(t.owner)?.name ?? t.owner] : [])].join(", ")})`).join("\n");
  }

  #teamPaths(team: string): MemoryPaths | undefined {
    return (this.d.teams.of(team)?.members ?? []).map((id) => this.d.memory?.(id)).find((p) => p?.teamName === team);
  }

  #notesWaiting(me: Actor, team: string): string {
    const own = selfOf(me), paths = own && this.d.teams.of(team)?.leader === own.id ? this.d.memory?.(own.id) : undefined;
    const waiting = paths ? pendingNotes(paths).filter((n) => n.scope === "team") : [];
    return waiting.length ? `\n\nTeam notes waiting for you:\n${waiting.map((n) => `${n.id}: ${n.text}`).join("\n")}\nAnswer each with approve or refuse and its id.` : "";
  }

  #contextFor(team: string, m: AgentMessage): TeamContextLine[] {
    return this.d.teams.conversation(team, TEAM_CONTEXT_LINES * 2).filter((l) => !(same(l.from, m.from) && l.text === m.text)).slice(-TEAM_CONTEXT_LINES).map(contextLine);
  }

  #changeTasks<T>(team: string, change: () => T): T {
    const out = change();
    if (typeof out !== "string") this.d.say({ ev: "team.tasks", team, items: this.tasks(team) });
    return out;
  }

  #tell(me: Actor, to: NamedAgent, m: Outgoing, mode?: AgentRequest["mode"], as?: NamedAgent): string | undefined {
    const target = this.#settle(me, to), out = this.#outgoing(me, target, m, as);
    this.#record(m.team ?? target.team ?? me.agent?.team, { from: out.from, to: target.name, kind: m.kind ?? "message", ...(mode ? { mode } : {}), ...(m.text ? { text: m.text } : {}) });
    return this.#deliver(target, out);
  }

  #outgoing(me: Actor, to: NamedAgent, m: Outgoing, as?: NamedAgent): AgentMessage {
    return { to: to.name, hop: 1, reply: false, ...stampOf(me, as), ...m };
  }

  #record(team: string | undefined, line: Omit<TeamFeedLine, "at">): void {
    const full: TeamFeedLine = { at: Date.now(), ...line };
    this.d.teams.record(team, full);
    this.d.say(team ? { ev: "team.feed", team, items: [full], added: true } : { ev: "agents.feed", items: [full], added: true });
  }

  asksEvent(): EngineEvent {
    const nameOf = (id: string): string => (id === PERSON ? PERSON_NAME : this.find(id)?.name ?? id);
    return { ev: "agent.asks", items: this.#asks.map((k) => ({ id: k.from, from: nameOf(k.from), to: nameOf(k.to), kind: k.kind, ...(k.text ? { text: k.text } : {}) })) };
  }

  #open(ask: Ask): void { this.#setAsks([...this.#asks.filter((k) => k.kind !== ask.kind || subjectOf(k) !== subjectOf(ask)), ask]); }

  #setAsks(next: Ask[]): void {
    this.#asks = next;
    this.#keepNotes();
    this.d.say(this.asksEvent());
  }

  #changed(): void {
    this.d.say(this.event());
    this.#watch();
  }

  #watch(): void { this.d.watch?.([...this.members().flatMap((a) => awayAgentOf(a.id)?.computer ?? []), ...this.#letters.computers()]); }

  #deliver(a: NamedAgent, m: AgentMessage): string | undefined {
    if (awayAgentOf(a.id)) { void this.#sendAway(a, m); return undefined; }
    const on = this.#on.get(a.id) ?? this.#attach(a);
    if (!on) { this.d.profiles.post(a.id, m); return this.#wokenBy(a, m); }
    this.#place(a, this.#keep(a.id, m));
    return undefined;
  }

  #place(a: NamedAgent, m: AgentMessage): void {
    const on = this.#on.get(a.id);
    if (!on) return;
    if (m.kind === "plan_approval_response" && m.approved) on.planning = false;
    if (!on.sent.length && !on.run.busy()) { on.waiting.push(m); this.#send(on, a, on.waiting.shift()!); }
    else if (this.#joins(on, a, m)) this.#send(on, a, m, true);
    else on.waiting.push(m);
  }

  #joins(on: On, a: NamedAgent, m: AgentMessage): boolean {
    const leader = a.team ? this.d.teams.of(a.team)?.leader : undefined;
    return m.reply || (m.sender !== undefined && (m.sender === leader || on.sent.some((s) => s.message.sender === m.sender && s.message.from === m.from)));
  }

  #wokenBy(a: NamedAgent, m: AgentMessage): string | undefined {
    const said = this.#wake(a, undefined, undefined, true);
    if (!this.#on.has(a.id)) return said;
    this.#record(m.team ?? a.team, { from: m.from, to: a.name, kind: "wake", text: `woken to answer ${m.from}` });
    return undefined;
  }

  #attach(a: NamedAgent): On | undefined {
    const run = this.d.host.attached?.(a.id);
    if (!run) return undefined;
    const on: On = { run, sent: [], waiting: [], planning: a.plan === true, stopping: false, borrowed: true };
    this.#on.set(a.id, on);
    on.waiting.push(...this.#takenUp(a));
    this.#changed();
    return on;
  }

  #send(on: On, a: NamedAgent, m: AgentMessage, joins = false): void {
    const qid = randomUUID(), sent: Sent = { message: m, qid, read: false };
    on.sent.push(sent);
    const text = rendered(m, a.team, m.reply ? [] : m.context ?? (m.team ? this.#contextFor(m.team, m) : []));
    on.run.prompt({ text, qid, ...(joins && m.kind !== "plan_approval_response" ? {} : { mode: on.planning ? "plan" as const : "usual" as const }), from: { agent: m.sender ?? NO_SENDER, name: m.from, ...(m.caps?.length ? { caps: m.caps } : {}) } });
    this.#tellLeader(a);
  }
}
