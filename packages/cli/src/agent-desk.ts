import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { SESSIONS_META_FILE, SessionMetaFile, removedAmong } from "./session-meta.ts";
import { whyOf } from "./why.ts";
import type { Ask, DeskBook, Heard } from "./desk-book.ts";
import { DESK_WORDS, atClock, standingWords, type Standing } from "./desk-words.ts";
import { Orders, keyOf, orderKey, type Order } from "./orders.ts";
import { Talks } from "./talks.ts";
import { LETTER_KEPT_MS, Letters, lostOnTheWay, pauseFor, type Letter, type Pause } from "./letters.ts";
import { AGENT_FILE, AgentProfiles, FileSessionStore, NotSaved, STATE_WORDS, TeamBook, lockedChange, parseAgentFile, writeAtomically, agentMessage, agentRights, answerFor, isReady, pendingEvent, pendingNotes, replyText, resolvePending, thisProcess, type AgentAction, type AgentControl, type AgentMessage, type AgentProfile, type AgentRequest, type MemoryPaths, type NamedAgent, type Saved, type Team, type TeamTask } from "@navvied/engine";
import { AGENT_ID, AGENT_ID_CHARS, TEAM_CONTEXT_CHARS, TEAM_CONTEXT_LINES, TEAM_NAME, TEAM_NAME_MOST, awayAgentId, awayAgentOf, teamConversationId, type AgentInfo, type AgentModelInfo, type Effort, type StoppedBy, type TeamContextLine, type TeamSaid, type MemoryPendingItem, type AgentMessageKind, type AgentRemoteCommand, type AgentState, type EngineEvent, type PromptFrom, type SessionKind, type TeamFeedLine, type TeamTaskInfo } from "@navvied/protocol";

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
const stateOf = (a: { on: boolean; busy: boolean; doing?: string }): string => a.doing ?? (a.busy ? "working" : a.on ? "ready" : "asleep, a message wakes it");
const ANSWERED_KINDS: ReadonlySet<NonNullable<AgentMessage["kind"]>> = new Set(["message", "task_assignment"]);

export interface Conversation { id: string; title?: string; running?: boolean }
export interface Caller { id?: string; person: boolean; folder?: string }
export const PERSON_CALLER: Caller = { person: true };
export interface Handed { text: string; qid: string; note?: string; continues?: true; from: PromptFrom; mode?: "plan" | "usual" }
export interface RunningAgent { prompt(message: Handed): void; stop(cancelTurn: boolean, by: StoppedBy): void; busy(): boolean; cancel?(by: StoppedBy): void; unsend?(qid: string): void; helpers?(): readonly string[]; commands?(): number }
export interface Turn { title?: string; running: boolean }
export interface DeskHost { start(agent: NamedAgent): RunningAgent | string; toPerson(text: string): void; attached?(conversation: string): RunningAgent | undefined; turnOf?(conversation: string, kind: SessionKind): Turn | undefined; cancel?(conversation: string, kind: SessionKind): void }
export const NOT_WAKEABLE_HERE = "Agents wake only while navvied runs as an app or a service; its messages wait until then.";
export const offlineHost: DeskHost = { start: () => NOT_WAKEABLE_HERE, toPerson: () => undefined };
export interface AgentView extends NamedAgent { on: boolean; busy: boolean; reachable?: false; picture?: string; doing?: string }
const UNREACHABLE = "unreachable";
type SeenState = AgentState | typeof UNREACHABLE;
export interface AwayAgent { id: string; name: string; on: boolean; busy: boolean; team?: string; doing?: string }
export interface AwayComputer { id: string; name: string; reachable: boolean; items: AwayAgent[] }
export interface AwayMessage { to: string; from: string; sender?: string; caps?: string[]; thread?: string; text: string; reply?: true; kind?: AgentMessageKind; approved?: boolean; team?: string; context?: TeamContextLine[]; path?: string[]; circle?: true; covers?: string[] }
export type AwayRequest = Omit<AgentRemoteCommand, "cmd">;
export interface AwaySaid { ok: boolean; msg: string; delivery?: "refused" | "unknown" }
export interface Away { list(): Promise<AwayComputer[]>; here(): Promise<string | undefined>; names(): Promise<ReadonlyMap<string, string>>; message(computer: string, m: AwayMessage): Promise<AwaySaid>; request(computer: string, r: AwayRequest): Promise<AwaySaid> }
const no = (msg: string): AwaySaid => ({ ok: false, msg });
const yes = (msg: string): AwaySaid => ({ ok: true, msg });
const THROUGH_RELAY = "A request from another computer must come through the relay from a computer of the account.";
const NEEDS_SENDER = "A message from another computer must carry the id of the agent that sends it.";
export interface DeskParts { profiles: AgentProfiles; teams: TeamBook; host: DeskHost; say(e: EngineEvent): void; conversations?(named: readonly string[]): readonly Conversation[]; gone?(named: readonly string[]): readonly string[]; modelChosen?(conversation: string, model: string): void; away?: Away; named?(conversation: string, name: string): void; watch?(computers: readonly string[]): void; memory?(conversation: string): MemoryPaths; models?(): AgentModelInfo[]; keepFile?(agent: string, name: string, data: Buffer): string; noted?(what: string, error: unknown): void; now?(): number; stateRetryMs?: readonly number[]; heardKept?: number; pause?: Pause; book?: Pick<DeskBook, "read" | "save"> }

interface Sent { message: AgentMessage; qid: string; read: boolean; before: ReadonlySet<string>; drafts: string[] }
interface Open { message: AgentMessage; before: ReadonlySet<string>; drafts: string[] }
interface On { run: RunningAgent; sent: Sent[]; waiting: AgentMessage[]; open: Open[]; returned?: ReadonlySet<string>; planning: boolean; stopping: boolean; borrowed?: true; takenBack?: true }
interface Later { asker: string; from: string; serves: string[] }
interface TurnOf { serves: Set<string>; person?: string }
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
type Outgoing = Omit<AgentMessage, "from" | "to" | "reply">;
type SayAction = "message" | "answer" | "note" | "withdraw" | "watch";
interface Actor { name: string; rights: "person" | NamedAgent[]; agent?: NamedAgent; folder?: string; screen?: true }

const ON_COMPUTER = " on ";
const folded = (text: string): string => text.trim().toLowerCase().replace(/[\u2018\u2019\u02bc`]/g, "'");
const same = (a: string, b: string): boolean => folded(a) === folded(b);
const LISTED_STATE = /:\s*(?:on(?:,\s*working)?|off|working(?:,[^:]*)?|ready|asleep(?:,\s*a message wakes it)?|not reachable|waits for [^:]*(?::\d\d)?)\s*$/i;
const OWN_LINE = " (you)";
const LISTED_TEAM = /\s+\((?:leader of|in) [^)]*\)\s*$/i;
const ENDED_WITHOUT_WORDS = "My turn ended without an answer.";
const answered = (): undefined => undefined;
const begun = (m: AgentMessage): AgentMessage => ({ ...m, interrupted: true, tries: (m.tries ?? 0) + 1 });
const letGoOf = ({ held: _held, ...m }: AgentMessage): AgentMessage => m;
const lastOfEach = (messages: readonly AgentMessage[]): AgentMessage[] => messages.filter((m, i) => !messages.some((later, j) => j > i && later.sender === m.sender && later.from === m.from));
const MOST_TRIES = 3;
const GAVE_UP = "I was cut off three times while I worked on this, so I stopped. Ask again if you still want it.";
const alreadyThere = (name: string): string => `${name} already has this message and has not finished it, so it was not sent again.`;
const KEPT_FOR_LATER = " Your message is kept and goes out by itself once it is.";
const QUOTED_CHARS = 200;
const undeliveredWords = (l: Letter, why: string | undefined): string => `${why ? `Your message was refused: ${why}` : "Your message was not delivered: that computer could not be reached for 24 hours."} You wrote: ${cut(l.message.text, QUOTED_CHARS)}`;
const heardKey = (m: AwayMessage, computer: string): string | undefined => (m.thread && (m.reply || ANSWERED_KINDS.has(m.kind ?? "message")) ? createHash("sha256").update(JSON.stringify([computer, m.sender, m.to, m.thread, m.reply === true, m.text])).digest("base64url") : undefined);
const COULD_NOT_ANSWER = "I could not answer: ";
const NOT_FINISHED = "I did not finish: ";
const answerWords = (text: string, failed: string | undefined): string => {
  const said = text.trim();
  if (failed) return said ? `${said}\n\n${NOT_FINISHED}${failed}` : `${COULD_NOT_ANSWER}${failed}`;
  return said || ENDED_WITHOUT_WORDS;
};
const asListed = (to: string): string => to.replace(LISTED_STATE, "").replace(LISTED_TEAM, "").replace(OWN_LINE, "").trim();
const THREAD_BYTES = 16;
const thread = (): string => randomBytes(THREAD_BYTES).toString("hex");
export const STATE_RETRY_MS: readonly number[] = [1_000, 5_000, 20_000];
export const HEARD_KEPT = 1_000;
const NOT_ASKED = "That answer belongs to no question this computer asked.";
const QUESTION = /[?\u037e\u055e\u061f\u1367\u1945\u2047-\u2049\u2cfa\u2cfb\u2e2e\ua60f\ua6f7\ufe16\ufe56\uff1f](?=$|[\s"'\u2019\u201d)\]*_!.,])/u;
const SEVERAL = /\s*[,;&\n]\s*/;
const MOST_PATH = 100;
const rawId = (id: string): string => awayAgentOf(id)?.id ?? id;
const isOrder = (m: AgentMessage): boolean => !m.reply && ANSWERED_KINDS.has(m.kind ?? "message");
const isNote = (m: AgentMessage): boolean => m.kind === "note" && !m.wakes;
const orderKeyIn = (agent: string, m: AgentMessage): string => keyOf(m.thread, agent);
const BODY: Record<NonNullable<AgentMessage["kind"]>, (m: AgentMessage) => string> = {
  message: (m) => m.text,
  note: (m) => m.text,
  task_assignment: (m) => m.text,
  plan_approval_request: (m) => `Plan to approve or refuse: ${m.text}`,
  plan_approval_response: (m) => (m.approved ? "Your plan is approved." : `Your plan is refused${m.text ? `: ${m.text}` : "."}`),
  stop_request: () => "Asks you to stop. Answer with approve or refuse.",
  stop_approved: () => "Approved your stop.",
  stop_refused: (m) => `Refused to stop${m.text ? `: ${m.text}` : "."}`,
};
const feedKind = (kind: AgentMessage["kind"]): AgentMessageKind => (kind === undefined || kind === "note" ? "message" : kind);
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
  readonly #orders: Orders;
  readonly #talks = new Talks();
  readonly #turns = new Map<string, TurnOf>();
  readonly #served = new Map<string, readonly string[]>();
  readonly #personAt = new Map<string, number>();
  readonly #asking = new Map<string, "approval" | "question">();
  readonly #limits = new Map<string, number>();
  readonly #later = new Map<string, Later[]>();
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
    this.#orders = new Orders(() => { this.#keepNotes(); }, notes?.orders);
    for (const { id, ...settled } of notes?.settled ?? []) this.#settled.set(id, settled);
    for (const { key, at } of notes?.heard ?? []) this.#heardLetters.set(key, at);
    this.#letters = new Letters({
      away: { message: (computer, m) => d.away!.message(computer, m) },
      now: () => this.#now(),
      retryMs: d.stateRetryMs ?? STATE_RETRY_MS,
      pause: d.pause ?? pauseFor,
      closing: this.#closing.signal,
      changed: () => { this.#keepNotes(); this.#watch(); },
      lost: (l) => { this.#awayState.set(awayAgentId(l.computer, l.agent), UNREACHABLE); this.#changed(); this.#stuckAt(awayAgentId(l.computer, l.agent)); },
      undelivered: (l, why) => { this.#returnToSender(l, why); },
    }, notes?.letters);
  }

  #keepNotes(): void {
    this.d.book?.save({
      asks: this.#asks,
      orders: this.#orders.all(),
      settled: [...this.#settled].map(([id, settled]) => ({ id, ...settled })),
      heard: [...this.#heardLetters].map(([key, at]): Heard => ({ key, at })),
      letters: [...this.#letters.all()],
    });
  }

  #returnToSender(l: Letter, why: string | undefined): void {
    const { thread: id, reply } = l.message, words = undeliveredWords(l, why), from = awayAgentId(l.computer, l.agent), order = this.#orders.of(id, from), to = l.by ? this.find(l.by) : undefined;
    if (reply) this.d.noted?.(`an answer to ${l.name} could not be delivered`, new Error(why ?? "that computer could not be reached for 24 hours"));
    else if (to) this.#arrive(order, to, { from: l.name, to: to.name, text: words, thread: id ?? thread(), reply: true, sender: from });
    else this.d.host.toPerson(`${l.name}: ${words}`);
  }

  members(): NamedAgent[] {
    this.#current();
    return membersOf((id) => this.#profileOf(id), this.d.teams, this.#conversationList(), this.#computers);
  }

  conversationsChanged(): void { this.#forgetKept(); }

  conversationRemoved(id: string): void {
    this.#leaveFor(id, DESK_WORDS.gone);
    this.#forget(id);
    this.#changed();
  }

  #leaveFor(id: string, words: string): void {
    const on = this.#on.get(id), kept = this.d.profiles.inbox(id), held = on ? [...on.sent.map((s) => s.message), ...on.waiting, ...on.open.map((o) => o.message)] : [];
    const asked = [...held, ...kept.filter((m) => !held.some((h) => h.key !== undefined && h.key === m.key))].filter((m) => isOrder(m) && m.sender !== PERSON);
    const me: NamedAgent = { id, name: this.find(id)?.name ?? asked[0]?.to ?? this.#orders.to(id)[0]?.name ?? UNTITLED, soul: "" };
    if (on) { on.run.stop(true, "person"); this.#on.delete(id); }
    this.#turnOver(id);
    this.#served.delete(id);
    this.#later.delete(id);
    for (const order of this.#orders.by(id)) this.#withdraw(order, me.name);
    for (const m of lastOfEach(asked)) this.#answer(me, m, words, asked);
    for (const order of this.#orders.to(id)) { const to = this.find(order.by); if (to && !order.delivered) this.#arrive(order, to, { from: order.name, to: to.name, text: words, thread: order.thread, reply: true, sender: id }); }
    this.#note(id, kept, answered);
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
    if (ended) this.#turnOver(id);
    if (ended) for (const kind of ["agent", "chat"] as const) this.#cancelling.delete(`${kind}:${id}`);
    this.#conversations = this.#conversationList().map((c) => (c.id !== id ? c : ended ? idle(c) : { ...c, running: true }));
    const a = this.find(id);
    if (!a || a.id !== id) return;
    this.d.say({ ev: "agent", item: infoOf({ ...a, ...this.#stateOf(a), ...this.#pictureOf(a) }) });
    this.#tellLeader(a);
    if (ended) this.#nowFree(a);
  }

  tasks(team: string): TeamTaskInfo[] { const all = this.d.teams.tasks(team); return all.map((t) => ({ ...t, ready: isReady(t, all) })); }

  controlFor(caller: Caller | (() => Caller)): AgentControl {
    return {
      act: (r, from) => {
        const me = this.#actor(typeof caller === "function" ? caller() : caller);
        return this.#act(from && me.rights === "person" ? this.#turnActor(from, me) : me, r);
      },
      asker: () => { const id = (typeof caller === "function" ? caller() : caller).id; return id === undefined ? undefined : this.#askerOf(id); },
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
    this.#leaveFor(found.id, DESK_WORDS.removed);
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
    const from = awayAgentId(computer, m.sender), order = m.reply ? this.#orders.of(m.thread, from) : undefined;
    if (m.reply && !order) return no(NOT_ASKED);
    const agent = order ? this.find(order.by) : this.find(m.to), chain = this.#chain(computer, sender, m.caps);
    if (!agent || awayAgentOf(agent.id)) return no(this.#unknown(m.to, []));
    const kind = m.kind ?? "message";
    const refused = this.#acceptFrom(chain, agent, kind, m.approved === true, m.text, m.thread);
    if (refused === ALREADY) return yes("That request is already settled.");
    if (refused) return no(refused);
    if (order) this.#letters.answered(m.thread!, computer, m.sender);
    const team = m.team && !m.reply && agent.team === m.team ? { team: m.team, context: m.context ?? [] } : {};
    const message: AgentMessage = { from: sender.name, to: agent.name, text: m.text, thread: m.thread ?? thread(), reply: m.reply === true, sender: sender.id, ...(m.path?.length ? { path: m.path } : {}), ...(m.circle ? { circle: true as const } : {}), ...(chain.length > 1 ? { caps: chain.slice(1).map((a) => a.id) } : {}), kind, ...(m.approved !== undefined ? { approved: m.approved } : {}), ...team };
    this.#record(agent.team, { from: sender.name, to: agent.name, kind: m.reply ? "answer" : kind, ...(m.text ? { text: m.text } : {}) });
    this.#talks.say(sender.id, agent.id, m.text);
    if (m.reply && m.team && sender.team === m.team) this.#inTeamConversation(sender, m.team, { to: agent.name, text: m.text, thread: message.thread, ...(message.caps ? { caps: message.caps } : {}) });
    const asleep = order ? this.#arrive(order, agent, message, this.#covered(order, m.covers)) : this.#deliver(agent, message);
    if (heard) this.#hear(heard);
    if (kind === "task_assignment") return yes(asleep ? `${agent.name} has the task. ${asleep}` : `${agent.name} has the task and is on.`);
    return yes(asleep ? `${agent.name} is off: ${asleep}` : `Sent to ${agent.name}.${this.#noteworthy(agent)}`);
  }

  #covered(order: Order, threads: readonly string[] | undefined): Order[] {
    const same = this.#orders.by(order.by).filter((o) => o.to === order.to && o !== order && !o.watch && o.answer === undefined && !o.delivered);
    return same.filter((o) => (threads ? threads.includes(o.thread) : o.at <= order.at));
  }

  #hear(key: string): void {
    const now = this.#now();
    for (const [old, at] of this.#heardLetters) if (now - at > LETTER_KEPT_MS) this.#heardLetters.delete(old);
    this.#heardLetters.set(key, now);
    for (const old of this.#heardLetters.keys()) { if (this.#heardLetters.size <= (this.d.heardKept ?? HEARD_KEPT)) break; this.#heardLetters.delete(old); }
    this.#keepNotes();
  }

  async remote(r: AwayRequest, computer: string | undefined): Promise<AwaySaid> {
    if (!computer || !this.d.away) return no(THROUGH_RELAY);
    const sender = await this.#sender(computer, r.sender, r.from), agent = this.find(r.to), chain = this.#chain(computer, sender, r.caps);
    if (!agent || awayAgentOf(agent.id)) return no(this.#unknown(r.to, []));
    if (r.action === "tasks" || r.action === "take" || r.action === "update" || r.action === "state") return this.#fromMember(sender, chain, r);
    if (r.action === "file") return this.d.keepFile ? yes(this.d.keepFile(agent.id, r.name ?? "file", Buffer.from(r.data ?? "", "base64"))) : no("Files are not kept here.");
    if (r.action === "note" || r.action === "waits" || r.action === "withdraw" || r.action === "watch") return this.#aboutAnOrder(sender, agent, r);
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

  #aboutAnOrder(sender: NamedAgent, agent: NamedAgent, r: AwayRequest): AwaySaid {
    const text = r.text ?? "";
    if (r.action === "note") { this.#leaveNote(agent, { from: sender.name, to: agent.name, text, thread: r.thread ?? thread(), reply: false, sender: sender.id, kind: "note" }); return yes(DESK_WORDS.noted(agent.name)); }
    if (!r.thread) return no("That request needs the thread it is about.");
    if (r.action === "waits") { const order = this.#orders.of(r.thread, sender.id); if (order) this.#tellWaits(order, text); return yes(""); }
    if (r.action === "withdraw") {
      const watch = this.#orders.of(r.thread, agent.id);
      if (watch?.by === sender.id) this.#orders.close(watch);
      this.#takeBack(agent, r.thread, sender.id, sender.name);
      return yes(DESK_WORDS.tookBack(agent.name, 1));
    }
    if (this.#isFree(agent)) { this.#deliver(sender, { from: agent.name, to: sender.name, text: DESK_WORDS.nowFree, thread: r.thread, reply: true, sender: agent.id }); return yes(""); }
    this.#orders.open({ thread: r.thread, by: sender.id, to: agent.id, name: agent.name, text: "", at: this.#now(), under: [], watch: true });
    return yes("");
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

  personWrote(id: string): void {
    const turn = this.#turnBegun(id);
    turn.person ??= `person:${randomUUID()}`;
    turn.serves.add(turn.person);
    this.#personAt.set(id, this.#now());
    this.#talks.personWrote(id);
    const agent = this.find(id), notes = agent ? this.#takeNotes(id) : [];
    if (!agent || !notes.length) return;
    const on = this.#on.get(id) ?? this.#attach(agent);
    if (on) for (const note of notes) this.#hand(on, agent, note, true); else this.#note(id, notes, letGoOf);
  }

  commandEnded(id: string, text: string): void {
    const later = this.#later.get(id) ?? [], agent = this.find(id), said = text.trim();
    this.#later.delete(id);
    if (!agent || !said) return;
    for (const { asker, from, serves } of new Map(later.map((l) => [l.asker, l])).values()) {
      const to = this.find(asker), at = awayAgentOf(asker), words = DESK_WORDS.afterTheAnswer(said);
      if (at) void this.d.away?.request(at.computer, { to: at.id, action: "note", ...onWireStamp(stampOf(asItself(agent))), text: words });
      else if (to) this.#deliver(to, { from, to: to.name, text: words, thread: thread(), reply: false, sender: id, kind: "note", wakes: true, serves });
    }
  }

  goesOn(id: string): void { this.#turns.set(id, { serves: new Set(this.#orders.by(id).at(-1)?.under) }); }

  turnStopped(id: string): void {
    if (this.#closing.signal.aborted || this.#on.get(id)?.takenBack) return;
    const serves = this.#serving(id), name = this.find(id)?.name ?? UNTITLED, on = this.#on.get(id);
    const withdrawn = new Set(this.#orders.under(id, serves).map((order) => { this.#withdraw(order, name); return orderKey(order); }));
    if (!on || !withdrawn.size) return;
    const late = on.waiting.filter((m) => m.about?.some((key) => withdrawn.has(key)));
    on.waiting = on.waiting.filter((m) => !late.includes(m));
    this.#note(id, late, (m) => ({ ...letGoOf(m), kind: "note" }));
  }

  waitsForPerson(id: string, what: "approval" | "question" | undefined, title = "", watched = false): void {
    if (!what) { if (this.#asking.delete(id)) this.#standingChanged(id); return; }
    this.#asking.set(id, what);
    this.#standingChanged(id);
    const agent = this.find(id);
    if (!agent || watched) return;
    for (const m of this.#servedBy(id)) this.#sayWaits(agent, m, DESK_WORDS.waitsForPerson(what, title));
  }

  limited(id: string, until: number | undefined): void {
    if (until === undefined) { if (this.#limits.delete(id)) this.#standingChanged(id); return; }
    this.#limits.set(id, until);
    this.#standingChanged(id);
    this.#stuckAt(id);
  }

  #standingChanged(id: string): void {
    const a = this.find(id);
    if (a?.id === id) this.d.say({ ev: "agent", item: infoOf(this.#viewOf(a)) });
  }

  #turnBegun(id: string): TurnOf {
    const turn = this.#turns.get(id) ?? { serves: new Set<string>() };
    this.#turns.set(id, turn);
    return turn;
  }

  #serving(id: string): ReadonlySet<string> { return this.#turns.get(id)?.serves ?? new Set(this.#served.get(id)); }

  #turnOver(id: string): void {
    const turn = this.#turns.get(id);
    if (turn?.serves.size) this.#served.set(id, [...turn.serves]);
    this.#turns.delete(id);
    this.#asking.delete(id);
    this.#limits.delete(id);
  }

  #servedBy(id: string): AgentMessage[] {
    const on = this.#on.get(id), serves = this.#serving(id);
    return [...(on?.sent ?? []).filter((s) => s.read).map((s) => s.message), ...(on?.open ?? []).map((o) => o.message)].filter((m) => isOrder(m) && serves.has(orderKeyIn(id, m)));
  }

  turnTook(id: string, qids: readonly string[]): void {
    for (const sent of this.#on.get(id)?.sent ?? []) if (qids.includes(sent.qid)) this.#begin(id, sent);
  }

  #begin(id: string, sent: Sent): void {
    if (sent.read) return;
    sent.read = true;
    sent.before = new Set(this.#on.get(id)?.run.helpers?.());
    const { serves } = this.#turnBegun(id);
    const { message } = sent;
    for (const key of isOrder(message) ? [orderKeyIn(id, message)] : message.serves ?? []) serves.add(key);
    for (const key of message.about ?? []) for (const request of this.#orders.at(key)?.under ?? []) serves.add(request);
    this.#note(id, [message], begun);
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

  #takeNotes(id: string): AgentMessage[] { return this.d.profiles.inbox(id).some(isNote) ? this.d.profiles.hold(id, isNote) : []; }

  #takenUp(a: NamedAgent, stoppedToo = false): AgentMessage[] {
    const all = this.d.profiles.hold(a.id, (m) => !isNote(m) && (stoppedToo || !m.stopped)).map(({ stopped: _stopped, ...m }): AgentMessage => m), given = all.filter((m) => (m.tries ?? 0) >= MOST_TRIES);
    for (const m of given) this.#answer(a, m, GAVE_UP, []);
    this.#note(a.id, given, answered);
    return all.filter((m) => !given.includes(m));
  }

  leftUnread(id: string, qids: readonly string[]): void {
    const on = this.#on.get(id);
    if (on) this.#putBack(id, on, on.sent.filter((s) => qids.includes(s.qid)));
  }

  #putBack(id: string, on: On, sent: readonly Sent[]): void {
    const back = sent.map((s) => (s.read ? begun(s.message) : s.message));
    const orders = back.filter((m) => !isNote(m));
    on.waiting.unshift(...orders);
    on.returned = new Set(orders.flatMap((m) => m.key ?? []));
    this.#note(id, back, (m) => (isNote(m) ? letGoOf(m) : m));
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
    for (const m of lastOfEach(given)) this.#answer(a, m, answerWords("", failed), given);
    this.#note(a.id, given, answered);
    const next = on.waiting.shift();
    if (next && this.#on.get(a.id) === on) this.#send(on, a, next);
  }

  turnEnded(id: string, text: string, failed?: string, stopped = false): void {
    const on = this.#on.get(id), agent = this.find(id);
    if (!on || !agent) return;
    const byThePerson = stopped && !on.takenBack, serves = this.#serving(id), read = on.sent.filter((s) => s.read);
    if (byThePerson) this.turnStopped(id);
    delete on.takenBack;
    on.sent = on.sent.filter((s) => !s.read);
    const messages = read.map((s) => s.message);
    for (const m of messages) if (m.reply) for (const key of m.about ?? []) { const order = this.#orders.at(key); if (order) this.#orders.close(order); }
    this.#note(id, messages.filter((m) => !isOrder(m)), answered);
    on.open.push(...read.filter((s) => isOrder(s.message)));
    const due = on.open.filter((o) => (byThePerson ? serves.has(orderKeyIn(id, o.message)) : !this.#blocked(id, on, o)));
    on.open = on.open.filter((o) => !due.includes(o));
    const served = (o: Open): boolean => serves.has(orderKeyIn(id, o.message)), unheard = due.filter((o) => !served(o));
    for (const o of on.open) this.#keepSaid(id, o, served(o) ? text : "");
    this.#answerDue(agent, due.filter(served), text, failed, byThePerson);
    on.open.push(...unheard);
    this.#turnOver(id);
    if (on.stopping) { this.#stop(agent); return; }
    if (on.sent.length) return;
    if (!byThePerson) this.#next(on, agent, failed);
    if (!on.sent.length) for (const { message } of unheard) this.#hand(on, agent, { from: message.from, to: agent.name, text: DESK_WORDS.answerNow, thread: message.thread, reply: false, kind: "note", serves: [orderKeyIn(id, message)], ...(message.sender ? { sender: message.sender } : {}) }, false);
    this.#letGoOnceDone(id, on);
    this.#tellLeader(agent);
    this.#nowFree(agent);
  }

  #blocked(id: string, on: On, o: Open): boolean {
    return this.#orders.under(id, new Set([orderKeyIn(id, o.message)])).length > 0 || (on.run.helpers?.() ?? []).some((helper) => !o.before.has(helper));
  }

  #keepSaid(id: string, o: Open, text: string): void {
    const said = [...o.message.said ?? [], ...o.drafts, ...(text.trim() ? [text.trim()] : [])];
    o.drafts = [];
    o.message = { ...o.message, said, waits: true };
    this.#note(id, [o.message], () => o.message);
  }

  #answerDue(agent: NamedAgent, due: readonly Open[], text: string, failed: string | undefined, stopped: boolean): void {
    const messages = due.map((o) => o.message);
    for (const m of lastOfEach(messages)) {
      if (stopped && m.sender === PERSON) continue;
      const mine = due.filter((o) => o.message.sender === m.sender && o.message.from === m.from);
      const earlier = mine.flatMap((o) => [...o.message.said ?? [], ...o.drafts]), closing = earlier.includes(text.trim()) ? "" : text.trim(), words = (last: string): string => [...earlier, last].filter(Boolean).join("\n\n");
      this.#answer(agent, m, stopped ? words(DESK_WORDS.stopped("person", text)) : answerWords(words(closing), failed), messages);
    }
    this.#note(agent.id, messages, answered);
  }

  #letGoOnceDone(id: string, on: On): void {
    if (on.borrowed && !on.sent.length && !on.waiting.length && !on.open.length && this.#on.get(id) === on) this.#giveBack(id, on);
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
    on.run.stop(on.sent.length > 0 || (byScreen && on.run.busy()) || (on.run.helpers?.().length ?? 0) > 0, by);
    this.#on.delete(id);
    const read = on.sent.filter((s) => s.read).map((s) => s.message), open = on.open.map((o) => o.message), rest = [...on.sent.filter((s) => !s.read).map((s) => s.message), ...on.waiting];
    if (closing) {
      this.#note(id, [...rest, ...open], (m) => ({ ...letGoOf(m), resumes: true }));
      this.#note(id, read, (m) => ({ ...letGoOf(m), resumes: true, interrupted: true }));
      return;
    }
    this.#turnOver(id);
    const theirs = [...read, ...open].filter((m) => isOrder(m) && m.sender === PERSON), stopped = [...read, ...open].filter((m) => !theirs.includes(m));
    this.#note(id, rest, letGoOf);
    this.#note(id, theirs, (m) => ({ ...letGoOf(m), interrupted: true, stopped: true }));
    this.#note(id, stopped, answered);
    if (!agent) return;
    for (const order of this.#orders.by(id)) this.#withdraw(order, agent.name);
    for (const m of lastOfEach(stopped.filter(isOrder))) if (m.sender === stopper) this.#closeFor(agent, m); else this.#answer(agent, m, [...m.said ?? [], DESK_WORDS.stopped(by, "")].join("\n\n"), stopped);
    for (const m of lastOfEach(rest.filter((x) => isOrder(x) && x.sender !== PERSON && x.sender !== stopper))) this.#sayWaits(agent, m, DESK_WORDS.offBeforeRead(by === "person" ? "The person" : by.name));
  }

  #closeFor(agent: NamedAgent, m: AgentMessage): void {
    const order = this.#orders.of(m.thread, agent.id);
    if (order) this.#orders.close(order);
  }

  #stateOf(a: NamedAgent): { on: boolean; busy: boolean; reachable?: false; doing?: string } {
    if (!awayAgentOf(a.id)) {
      const on = this.#on.get(a.id), running = this.#running(a.id), busy = running || on?.run.busy() === true || (on?.sent.length ?? 0) > 0, standing = this.#standing(a.id, on, busy);
      return { on: on !== undefined || running, busy, ...(standing ? { doing: standingWords(standing) } : {}) };
    }
    const seen = this.#awayState.get(a.id) ?? UNREACHABLE;
    return { on: seen === "on" || seen === "working", busy: seen === "working", ...(seen === UNREACHABLE ? { reachable: false as const } : {}) };
  }

  #standing(id: string, on: On | undefined, busy: boolean): Standing | undefined {
    const asking = this.#asking.get(id), until = this.#limits.get(id), waiting = (on?.waiting.length ?? 0) + (on?.sent.filter((s) => !s.read).length ?? 0);
    if (asking) return { is: asking };
    if (until !== undefined) return { is: "limit", until };
    if (busy) return on?.waiting.length ? { is: "working", waiting } : undefined;
    const names = [...new Set(this.#orders.by(id).filter((o) => !o.delivered).map((o) => o.name))];
    if (names.length) return { is: "agents", names };
    return on?.run.helpers?.().length ? { is: "helpers" } : undefined;
  }

  #viewOf(a: NamedAgent): AgentView { return { ...a, ...this.#stateOf(a), ...this.#pictureOf(a) }; }

  #isFree(a: NamedAgent): boolean { const on = this.#on.get(a.id); return !this.#stateOf(a).busy && !on?.waiting.length && !on?.open.length; }

  #nowFree(a: NamedAgent): void {
    const watching = this.#orders.to(a.id).filter((o) => o.watch && !o.delivered);
    if (!watching.length || !this.#isFree(a)) return;
    for (const order of watching) {
      const to = this.find(order.by) ?? { id: order.by, name: order.by, soul: "" }, answer: AgentMessage = { from: a.name, to: to.name, text: DESK_WORDS.nowFree, thread: order.thread, reply: true, sender: a.id };
      if (awayAgentOf(order.by)) { this.#orders.close(order); void this.#sendAway(to, answer); } else this.#arrive(order, to, answer);
    }
  }

  #stuckAt(id: string): void { for (const group of new Set(this.#orders.to(id).flatMap((o) => o.group ?? []))) this.#join(group); }

  #whyStuck(order: Order): string | undefined {
    const at = awayAgentOf(order.to), a = this.find(order.to);
    if (order.told) return at ? "waits for the person" : a && this.#stateOf(a).doing;
    if (at) return this.#awayState.get(order.to) === UNREACHABLE ? NOT_REACHABLE : undefined;
    const asking = this.#asking.get(order.to), until = this.#limits.get(order.to);
    return asking ? standingWords({ is: asking }) : until !== undefined ? standingWords({ is: "limit", until }) : undefined;
  }

  #sayWaits(worker: NamedAgent, m: AgentMessage, words: string): void {
    const at = m.sender ? awayAgentOf(m.sender) : undefined, order = this.#orders.of(m.thread, worker.id);
    if (order) this.#tellWaits(order, words);
    else if (at && this.d.away) void this.d.away.request(at.computer, { to: at.id, action: "waits", ...onWireStamp(stampOf(asItself(worker))), thread: m.thread, text: words });
  }

  #tellWaits(order: Order, words: string): void {
    const to = this.find(order.by);
    if (!to || order.told || order.delivered) return;
    this.#orders.change(order, { told: true });
    if (order.group) this.#join(order.group);
    else this.#deliver(to, { from: order.name, to: to.name, text: words, thread: order.thread, reply: false, sender: order.to, kind: "note", wakes: true, about: [orderKey(order)] });
  }

  #arrive(order: Order | undefined, to: NamedAgent, reply: AgentMessage, covered: readonly Order[] = []): string | undefined {
    if (!order) return this.#deliver(to, reply);
    const wrote = this.#personAt.get(to.id) ?? 0, text = wrote > order.at && !order.watch ? `${DESK_WORDS.outdated(order.at, wrote, order.text)}\n\n${reply.text}` : reply.text;
    if (order.group) {
      for (const other of covered) this.#orders.close(other);
      this.#orders.change(order, { answer: text });
      this.#join(order.group);
      return undefined;
    }
    for (const one of [order, ...covered]) this.#orders.change(one, { delivered: true });
    return this.#deliver(to, { ...reply, text, about: [order, ...covered].map(orderKey) });
  }

  #join(group: string): void {
    const all = this.#orders.group(group), came = all.filter((o) => o.answer !== undefined && !o.delivered), missing = all.filter((o) => o.answer === undefined).map((order) => ({ order, name: order.name, why: this.#whyStuck(order) }));
    const to = all[0] ? this.find(all[0].by) : undefined;
    if (!came.length || !to || missing.some((m) => m.why === undefined)) return;
    for (const { order } of missing) this.#orders.leaveGroup(order);
    for (const order of came) this.#orders.change(order, { delivered: true });
    const text = [...came.map((o) => `${o.name}:\n${o.answer}`), ...(missing.length ? [DESK_WORDS.missing(missing.map(({ name, why }) => ({ name, why: why! })))] : [])].join("\n\n");
    this.#deliver(to, { from: came.map((o) => o.name).join(" and "), to: to.name, text, thread: group, reply: true, sender: came[0]!.to, ...(came.length > 1 ? { caps: came.slice(1).map((o) => o.to) } : {}), about: came.map(orderKey) });
  }

  #withdraw(order: Order, by: string): void {
    if (!this.#orders.close(order) || order.delivered) return;
    if (order.group) this.#join(order.group);
    const at = awayAgentOf(order.to), worker = this.find(order.to);
    if (order.watch && !at) return;
    if (!at) { if (worker) this.#takeBack(worker, order.thread, order.by, by); return; }
    const asker = this.find(order.by);
    if (this.#letters.drop(order.thread, at.computer, at.id) || !this.d.away || !asker) return;
    void this.d.away.request(at.computer, { to: at.id, action: "withdraw", ...onWireStamp(stampOf(asItself(asker))), thread: order.thread }).then((said) => { if (!said.ok) this.d.noted?.(`what ${asker.name} took back could not be told to ${order.name}`, new Error(said.msg)); });
  }

  #takeBack(worker: NamedAgent, id: string, sender: string, by: string): void {
    const on = this.#on.get(worker.id), isIt = (m: AgentMessage): boolean => isOrder(m) && m.thread === id && m.sender === sender, key = keyOf(id, worker.id);
    for (const order of this.#orders.under(worker.id, new Set([key]))) this.#withdraw(order, worker.name);
    const kept = this.d.profiles.inbox(worker.id).filter(isIt);
    if (kept.length) this.#note(worker.id, kept, answered);
    if (!on) return;
    on.waiting = on.waiting.filter((m) => !isIt(m));
    const open = on.open.length;
    on.open = on.open.filter((o) => !isIt(o.message));
    const sent = on.sent.find((s) => isIt(s.message)), atWork = sent?.read ?? (open !== on.open.length && this.#serving(worker.id).has(key) && on.run.busy());
    on.sent = on.sent.filter((s) => s !== sent);
    if (sent && !sent.read) on.run.unsend?.(sent.qid);
    if (atWork) this.#endWorkOn(worker, on, key, DESK_WORDS.takenBack(by, kept[0]?.text ?? sent?.message.text ?? ""), by);
    this.#letGoOnceDone(worker.id, on);
    this.#changed();
  }

  #endWorkOn(worker: NamedAgent, on: On, key: string, words: string, by: string): void {
    const serves = this.#serving(worker.id);
    if (serves.size === 1 && serves.has(key) && on.run.cancel) { on.takenBack = true; on.run.cancel({ name: by }); return; }
    this.#send(on, worker, { from: by, to: worker.name, text: words, thread: thread(), reply: false, kind: "note" }, true);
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
    if (r.action === "list") return this.d.away ? Promise.all([this.#awayLists(), this.d.away.here()]).then(([away, here]) => this.#listText(me.agent?.id, away, here)) : this.#listText(me.agent?.id, []);
    if (r.action === "plan") return this.#plan(me, r.text ?? "", r.mode);
    if (r.action === "tasks" || r.action === "add" || r.action === "take" || r.action === "update") { const said = this.#taskAction(me, r); return said instanceof Promise ? said.then((x) => x.msg) : said.msg; }
    if (r.action === "spawn") return this.#spawn(me, r.to ?? "", r.text ?? "", r.mode, r.model, r.effort);
    const named = this.find(r.to ?? "");
    if (r.action === "message" || r.action === "note" || r.action === "answer" || r.action === "withdraw" || r.action === "watch") return this.#say(me, { ...r, action: r.action }, named);
    const target = named;
    if (target && r.action === "wake" && r.text && !awayAgentOf(target.id)) return this.#ask(me, target, r.text, r.mode);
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

  #say(me: Actor, r: AgentRequest & { action: SayAction }, named: NamedAgent | undefined): string | Promise<string> {
    const to = r.to ?? "", text = r.text ?? "";
    if (named) return this.#sayTo(me, r, named);
    const team = teamsOf(this.members()).find((t) => same(t.name, to));
    if (team && r.action === "message") return this.#askTeam(me, team, text, r.mode);
    const several = to.split(SEVERAL).filter(Boolean);
    if (several.length > 1) return this.#sayToEach(me, r, several);
    return this.d.away ? this.#findAway(to).then((found) => (Array.isArray(found) ? this.#unknownTo(me, to, found) : this.#sayTo(me, r, { id: awayAgentId(found.computer.id, found.id), name: awayName(found.name, found.computer.name), soul: "" }))) : this.#unknownTo(me, to, []);
  }

  #unknownTo(me: Actor, name: string, away: readonly AwayComputer[]): string {
    const asker = me.agent ? this.#askerOf(me.agent.id) : undefined;
    return `${this.#unknown(name, away)}${asker ? ` ${DESK_WORDS.workOf(asker)}` : ""}`;
  }

  #askerOf(id: string): string | undefined { return this.#servedBy(id).findLast((m) => m.sender !== undefined && m.sender !== PERSON)?.from; }

  #sayToEach(me: Actor, r: AgentRequest & { action: SayAction }, names: readonly string[]): string | Promise<string> {
    const group = r.action === "message" && me.agent ? thread() : undefined;
    const said = names.map((name) => { const at = this.find(name); return this.#say(me, { ...r, to: name, ...(group ? { group } : {}) }, at); });
    const together = (lines: readonly string[]): string => { if (group) this.#join(group); return lines.join("\n"); };
    return said.some((x) => typeof x !== "string") ? Promise.all(said).then(together) : together(said as string[]);
  }

  #sayTo(me: Actor, { files, ...r }: AgentRequest & { action: SayAction }, to: NamedAgent): string | Promise<string> {
    if (to.id === me.agent?.id) return DESK_WORDS.toYourself(to.name, this.#askerOf(to.id));
    const text = r.text ?? "";
    if (files?.length) return awayAgentOf(to.id) ? this.#sendFiles(me, to, files).then((sent) => (typeof sent === "string" ? sent : this.#sayTo(me, { ...r, text: DESK_WORDS.withFiles(text, sent) }, to))) : this.#sayTo(me, { ...r, text: DESK_WORDS.withFiles(text, files) }, to);
    switch (r.action) {
      case "message": { const asked = this.#askedBy(me, to); return asked && !QUESTION.test(text) ? this.#keepAnswer(asked, to, text) : this.#ask(me, to, text, r.mode, r.group, asked !== undefined); }
      case "answer": return this.#answerNow(me, to, text);
      case "note": return this.#sendNote(me, to, text);
      case "withdraw": return this.#takeBackFrom(me, to);
      case "watch": return this.#watchFor(me, to);
    }
  }

  async #sendFiles(me: Actor, to: NamedAgent, files: readonly string[]): Promise<string[] | string> {
    const { computer, id } = awayAgentOf(to.id)!, kept: string[] = [];
    if (!this.d.away) return THROUGH_RELAY;
    for (const file of files) {
      const said = await this.d.away.request(computer, { to: id, action: "file", ...onWireStamp(stampOf(me)), name: basename(file), data: readFileSync(file).toString("base64") });
      if (!said.ok) return DESK_WORDS.fileNotSent(basename(file), said.msg);
      kept.push(said.msg);
    }
    return kept;
  }

  #askedBy(me: Actor, to: NamedAgent): Open | undefined {
    const on = me.agent ? this.#on.get(me.agent.id) : undefined, from = (m: AgentMessage): boolean => isOrder(m) && (m.sender === to.id || (m.sender === undefined && same(m.from, to.name)));
    return on ? [...on.open, ...on.sent.filter((s) => s.read)].findLast((o) => from(o.message)) : undefined;
  }

  #keepAnswer(asked: Open, to: NamedAgent, text: string): string {
    asked.drafts.push(text.trim());
    return DESK_WORDS.keptAsAnswer(to.name);
  }

  #answerNow(me: Actor, to: NamedAgent, text: string): string {
    const asked = this.#askedBy(me, to), agent = me.agent, on = agent ? this.#on.get(agent.id) : undefined;
    if (!asked || !agent || !on) return DESK_WORDS.nothingToAnswer(to.name);
    const done = [...on.sent.filter((s) => s.read), ...on.open].filter((o) => isOrder(o.message) && o.message.sender === asked.message.sender && o.message.from === asked.message.from), messages = done.map((o) => o.message);
    on.sent = on.sent.filter((s) => !done.includes(s));
    on.open = on.open.filter((o) => !done.includes(o));
    for (const m of messages) for (const order of this.#orders.under(agent.id, new Set([orderKeyIn(agent.id, m)]))) if (order.under.length === 1) this.#withdraw(order, agent.name);
    this.#answer(agent, asked.message, [...done.flatMap((o) => [...o.message.said ?? [], ...o.drafts]), text].join("\n\n"), messages);
    this.#note(agent.id, messages, answered);
    return `Sent to ${to.name}.`;
  }

  #sendNote(me: Actor, to: NamedAgent, text: string): string | Promise<string> {
    const note: AgentMessage = { to: to.name, reply: false, ...stampOf(me), text, thread: thread(), kind: "note" }, at = awayAgentOf(to.id);
    this.#record(to.team ?? me.agent?.team, { from: note.from, to: to.name, kind: "message", text });
    if (at) return this.d.away ? this.d.away.request(at.computer, { to: at.id, action: "note", ...onWireStamp(note), text }).then((said) => said.msg) : THROUGH_RELAY;
    this.#leaveNote(to, note);
    return DESK_WORDS.noted(to.name);
  }

  #leaveNote(to: NamedAgent, note: AgentMessage): void {
    const on = this.#on.get(to.id) ?? (this.#running(to.id) ? this.#attach(to) : undefined);
    if (on && (on.run.busy() || on.sent.length)) this.#send(on, to, this.#keep(to.id, note), true); else this.d.profiles.post(to.id, note);
  }

  #takeBackFrom(me: Actor, to: NamedAgent): string {
    const mine = me.agent ? this.#orders.by(me.agent.id).filter((o) => o.to === to.id && !o.delivered) : [];
    for (const order of mine) this.#withdraw(order, me.name);
    return mine.length ? DESK_WORDS.tookBack(to.name, mine.length) : DESK_WORDS.noOrder(to.name);
  }

  #watchFor(me: Actor, to: NamedAgent): string | Promise<string> {
    if (!me.agent) return "Only an agent is told when another is free.";
    const at = awayAgentOf(to.id), order: Order = { thread: thread(), by: me.agent.id, to: to.id, name: to.name, text: "", at: this.#now(), under: [...this.#serving(me.agent.id)], watch: true };
    if (!at) {
      if (this.#isFree(to)) return DESK_WORDS.free(to.name);
      this.#orders.open(order);
      return DESK_WORDS.toldWhenFree(to.name, `is ${stateOf(this.#stateOf(to))}`);
    }
    if (!this.d.away) return THROUGH_RELAY;
    this.#orders.open(order);
    return this.d.away.request(at.computer, { to: at.id, action: "watch", ...onWireStamp(stampOf(me)), thread: order.thread }).then((said) => { if (!said.ok) this.#orders.close(order); return said.ok ? DESK_WORDS.toldWhenFree(to.name, "is asked") : said.msg; });
  }

  #noteworthy(a: NamedAgent): string {
    const asking = this.#asking.get(a.id), until = this.#limits.get(a.id);
    return asking ? DESK_WORDS.isAtWork(standingWords({ is: asking })) : until !== undefined ? DESK_WORDS.isAtWork(standingWords({ is: "limit", until })) : "";
  }

  #askTeam(me: Actor, team: Team, text: string, mode?: AgentRequest["mode"]): string {
    const all = team.members.flatMap((name) => this.find(name) ?? []), members = all.filter((a) => a.id !== me.agent?.id), group = me.agent && members.length > 1 ? thread() : undefined;
    if (!members.length) return `The ${team.name} team has no other members.`;
    this.#said(team.name, me.name, text, mentioned(text, all));
    const id = thread();
    for (const a of members) this.#tell(me, a, { kind: "message", text, thread: id, team: team.name }, mode, undefined, group);
    return `Sent to the ${team.name} team: ${members.map((a) => a.name).join(", ")}.`;
  }

  #ask(me: Actor, to: NamedAgent, text: string, mode?: AgentRequest["mode"], group?: string, inside = false): string | Promise<string> {
    const by = me.agent;
    if (by && this.#orders.by(by.id).some((o) => o.to === to.id && o.text === text && !o.watch && !o.delivered)) return alreadyThere(to.name);
    if (by && this.#talks.goesInCircles(by.id, to.id, text)) {
      const at = awayAgentOf(to.id);
      if (!at) this.#leaveNote(to, { from: by.name, to: to.name, text: DESK_WORDS.sameAgainTold(by.name), thread: thread(), reply: false, sender: by.id, kind: "note" });
      return DESK_WORDS.sameAgain(to.name);
    }
    const out = this.#outgoing(me, to, { kind: "message", text, thread: thread() }), said = inside ? DESK_WORDS.askedInside(to.name) : `Sent to ${to.name}.`, circle = this.#closesCircle(by, to) ? DESK_WORDS.circleAsked(to.name) : "";
    if (awayAgentOf(to.id)) {
      this.#record(to.team ?? by?.team, { from: out.from, to: to.name, kind: "message", text, ...(mode ? { mode } : {}) });
      return this.#sendAway(to, this.#ordered(by, to, out, group)).then((r) => (r.ok ? `${inside ? said : r.msg}${circle}` : r.msg));
    }
    const silent = to.reply && to.reply !== "answer" ? DESK_WORDS.neverAnswers(to.name) : "", asleep = this.#tell(me, to, { kind: "message", text, thread: out.thread }, mode, undefined, group);
    return asleep ? `${to.name} is off: ${asleep}` : `${said}${this.#noteworthy(to)}${circle}${silent}`;
  }

  #ordered(by: NamedAgent | undefined, to: NamedAgent, m: AgentMessage, group?: string): AgentMessage {
    if (!by || !isOrder(m)) return m;
    const path = [...new Set([...this.#pathOf(by), rawId(by.id)])];
    if (!to.reply || to.reply === "answer") this.#orders.open({ thread: m.thread, by: by.id, to: to.id, name: to.name, text: m.text, at: this.#now(), under: [...this.#serving(by.id)], ...(group ? { group } : {}) });
    this.#talks.say(by.id, to.id, m.text);
    return { ...m, path, ...(this.#closesCircle(by, to) ? { circle: true as const } : {}) };
  }

  #pathOf(a: NamedAgent): string[] { return this.#servedBy(a.id).flatMap((m) => m.path ?? []); }

  #closesCircle(by: NamedAgent | undefined, to: NamedAgent): boolean {
    return by !== undefined && this.#pathOf(by).includes(rawId(to.id)) && !this.#servedBy(by.id).some((m) => m.sender === to.id);
  }

  #answer(agent: NamedAgent, asked: AgentMessage, text: string, all: readonly AgentMessage[]): void {
    if (!ANSWERED_KINDS.has(asked.kind ?? "message")) return;
    const answer = answerFor(asked, agent.reply ?? "answer", text);
    if (!answer) return;
    this.#record(asked.team ?? agent.team, { from: agent.name, to: answer.to, kind: "answer", text });
    if (asked.team) this.#inTeamConversation(agent, asked.team, { to: answer.to, text, thread: asked.thread, ...(asked.caps?.length ? { caps: asked.caps } : {}) });
    if (answer.to === PERSON_NAME) { this.d.host.toPerson(`${agent.name} answered: ${text}`); return; }
    const to = (answer.reply && asked.sender ? this.find(asked.sender) : undefined) ?? this.find(answer.to), covers = all.filter((m) => m !== asked && m.sender === asked.sender && isOrder(m)).map((m) => m.thread);
    const reply: AgentMessage = { ...answer, ...(to ? { to: to.name } : {}), sender: agent.id, ...(asked.caps?.length ? { caps: asked.caps } : {}), ...(asked.team ? { team: asked.team } : {}), ...(answer.reply ? { covers } : { path: [...asked.path ?? [], rawId(agent.id)] }) };
    if (!answer.reply && to && asked.path?.includes(rawId(to.id))) { this.d.host.toPerson(`${agent.name} answered: ${text}`); return; }
    if (asked.sender) this.#talks.say(agent.id, asked.sender, text);
    const order = answer.reply ? this.#orders.of(asked.thread, agent.id) : undefined;
    if (answer.reply && asked.sender && (this.#on.get(agent.id)?.run.commands?.() ?? 0) > 0) this.#later.set(agent.id, [...this.#later.get(agent.id) ?? [], { asker: asked.sender, from: agent.name, serves: order?.under ?? [] }]);
    if (!to) { if (this.d.away) void this.#answerAway(reply, asked); return; }
    if (order && !awayAgentOf(to.id)) this.#arrive(order, to, reply, this.#covered(order, covers)); else this.#deliver(to, reply);
  }

  #inTeamConversation(from: NamedAgent, team: string, answer: { to: string; text: string; thread: string; caps?: string[] }): void {
    if (!this.#homeOf(team)) return;
    const ids = this.d.teams.of(team)?.members ?? [], text = answer.text;
    const named = mentioned(text, this.members().filter((a) => ids.includes(a.id) && a.id !== from.id && !same(a.name, answer.to)));
    this.#said(team, from.name, text, named);
    for (const a of named) {
      if (this.#talks.goesInCircles(from.id, a.id, text)) continue;
      this.#talks.say(from.id, a.id, text);
      this.#record(team, { from: from.name, to: a.name, kind: "message", text });
      this.#deliver(a, { from: from.name, to: a.name, text, thread: answer.thread, reply: false, sender: from.id, kind: "message", team, ...(answer.caps?.length ? { caps: answer.caps } : {}) });
    }
  }

  #homeOf(team: string): boolean { const leader = this.d.teams.of(team)?.leader; return !leader || !awayAgentOf(leader); }

  #said(team: string, from: string, text: string, named: readonly NamedAgent[]): void {
    const line: TeamSaid = { at: Date.now(), from, text, ...(named.length ? { mentions: named.map((a) => a.name) } : {}) };
    this.d.teams.say(team, line);
    this.d.say({ ev: "team.conversation", team, id: teamConversationId(team), items: [line], added: true });
  }

  #agents(): NamedAgent[] { const named = this.#namedIds(); return this.members().filter((a) => named.has(a.id) || a.team !== undefined); }

  #now(): number { return this.d.now?.() ?? Date.now(); }

  #listText(me: string | undefined, away: readonly AwayComputer[], computer?: string): string {
    const { items, teams } = this.view();
    const where = (a: AgentView): string => (computer && !awayAgentOf(a.id) ? ` on ${computer}` : "");
    const here = items.map((a) => `${a.name}${where(a)}${a.id === me ? OWN_LINE : ""}${a.team ? ` (${a.leader ? "leader of" : "in"} ${a.team})` : ""}: ${stateOf(a)}`);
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

  async #answerAway(reply: AgentMessage, asked: AgentMessage): Promise<void> {
    const at = asked.sender && reply.to === asked.from ? awayAgentOf(asked.sender) : undefined;
    const found = at ? { computer: { id: at.computer }, id: at.id } : await this.#findAway(reply.to);
    if (!Array.isArray(found)) await this.#post(found.computer.id, reply.to, reply.sender, { to: found.id, ...onWireStamp(reply), thread: reply.thread, text: reply.text, ...(reply.reply ? { reply: true as const, covers: reply.covers ?? [] } : {}), ...(reply.path ? { path: reply.path } : {}), ...(reply.team ? { team: reply.team } : {}) });
  }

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
    const said = await this.#sendAway(a, this.#ordered(me.agent, a, this.#outgoing(me, a, { kind: "task_assignment", text, thread: thread() })));
    return said.ok && task ? `${a.name} has task ${task.number}. ${said.msg}` : said.msg;
  }

  #sendAway(a: NamedAgent, m: AgentMessage): Promise<AwaySaid> {
    const there = awayAgentOf(a.id)!;
    if (!this.d.away) return Promise.resolve(no(THROUGH_RELAY));
    const message: AwayMessage = { to: there.id, ...onWireStamp(m), ...(m.thread ? { thread: m.thread } : {}), text: m.text, ...(m.path?.length ? { path: m.path.slice(-MOST_PATH) } : {}), ...(m.circle ? { circle: true as const } : {}), ...(m.reply ? { reply: true as const, covers: m.covers ?? [] } : {}), ...(m.kind && m.kind !== "message" && m.kind !== "note" ? { kind: m.kind } : {}), ...(m.approved !== undefined ? { approved: m.approved } : {}), ...(m.team ? { team: m.team, ...(m.reply ? {} : { context: this.#contextFor(m.team, m) }) } : {}) };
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
    this.#on.set(a.id, { run, sent: [], waiting: [], open: [], planning: a.plan === true, stopping: false, ...(borrowed ? { borrowed: true as const } : {}) });
    this.#tellLeader(a);
    if (by) this.#record(a.team, { from: by.name, to: a.name, kind: "wake", ...(mode ? { mode } : {}) });
    const on = this.#on.get(a.id)!;
    for (const m of this.#takenUp(a, by !== undefined && !borrowed)) if (!this.#stillWaits(a.id, on, m)) this.#place(a, m.waits ? { ...m, interrupted: true } : m);
    this.#letGoOnceDone(a.id, on);
    this.#changed();
    return `${a.name} is on.`;
  }

  #stillWaits(id: string, on: On, { waits, ...m }: AgentMessage): boolean {
    const open: Open = { message: { ...m, waits: true }, before: new Set(), drafts: [] };
    if (!waits || !this.#blocked(id, on, open)) return false;
    on.open.push(open);
    return true;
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
    const line: Omit<TeamFeedLine, "at"> = { from: out.from, to: to.name, kind: feedKind(m.kind), ...(mode ? { mode } : {}), ...(m.text ? { text: m.text } : {}) };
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
        this.#record(from.team ?? me.agent?.team, { from: out.from, to: from.name, kind: feedKind(reply.kind), ...(mode ? { mode } : {}), ...(decision.text ? { text: decision.text } : {}) });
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

  #tell(me: Actor, to: NamedAgent, m: Outgoing, mode?: AgentRequest["mode"], as?: NamedAgent, group?: string): string | undefined {
    const target = this.#settle(me, to), out = this.#ordered(me.agent, target, this.#outgoing(me, target, m, as), group);
    this.#record(m.team ?? target.team ?? me.agent?.team, { from: out.from, to: target.name, kind: feedKind(m.kind), ...(mode ? { mode } : {}), ...(m.text ? { text: m.text } : {}) });
    return this.#deliver(target, out);
  }

  #outgoing(me: Actor, to: NamedAgent, m: Outgoing, as?: NamedAgent): AgentMessage {
    return { to: to.name, reply: false, ...stampOf(me, as), ...m };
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
    else this.#send(on, a, m, true);
  }

  #wordsWith(a: NamedAgent, m: AgentMessage, joins: boolean): string | undefined {
    if (!isOrder(m)) return undefined;
    const others = joins && this.#servedBy(a.id).some((x) => x.sender !== m.sender);
    return [m.circle ? DESK_WORDS.circle : "", others ? DESK_WORDS.joins(m.from) : ""].filter(Boolean).join(" ") || undefined;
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
    const on: On = { run, sent: [], waiting: [], open: [], planning: a.plan === true, stopping: false, borrowed: true };
    this.#on.set(a.id, on);
    on.waiting.push(...this.#takenUp(a).filter((m) => !this.#stillWaits(a.id, on, m)));
    this.#changed();
    return on;
  }

  #send(on: On, a: NamedAgent, m: AgentMessage, joins = false): void {
    if (!joins) for (const note of this.#takeNotes(a.id)) this.#hand(on, a, note, false);
    this.#hand(on, a, m, joins && m.kind !== "plan_approval_response", this.#wordsWith(a, m, joins));
    this.#tellLeader(a);
  }

  #hand(on: On, a: NamedAgent, m: AgentMessage, keepsMode: boolean, note?: string): void {
    const qid = randomUUID();
    on.sent.push({ message: m, qid, read: false, before: new Set(), drafts: [] });
    const text = rendered(m, a.team, m.reply ? [] : m.context ?? (m.team ? this.#contextFor(m.team, m) : []));
    on.run.prompt({ text, qid, ...(note ? { note } : {}), ...(m.reply || m.about || m.serves ? { continues: true as const } : {}), ...(keepsMode ? {} : { mode: on.planning ? "plan" as const : "usual" as const }), from: { agent: m.sender ?? NO_SENDER, name: m.from, ...(m.caps?.length ? { caps: m.caps } : {}) } });
  }
}
