import { readFileSync, statSync } from "node:fs";
import { AGENT_PICTURE_MOST, AGENT_REPLY_WORDS, AGENT_STATE_WORDS, AUTO_WORD, PICTURE_TOO_BIG, SKILL_NAME, TASK_STATUS_WORDS, TEAM_MESSAGE_HINT, agentFormOf, agentSaveOf, agentState, effortChoices, modelChoices, replyChoice, askSentence, awayAgentOf, feedDetail, feedSentence, mergeCrews, personMayAnswer, speakerName, stopAllSaid, stoppable, teamScoped, waitingOn, withModel, type AgentAskInfo, type AgentInfo, type AgentModelInfo, type CrewMember, type CrewTeam, type EngineEvent, type TeamFeedLine, type TeamInfo, type TeamTaskInfo, type TeamTaskStatus, type TeamSaid } from "@navvied/protocol";
import type { Choice } from "./io.ts";
import { paint } from "./render.ts";
import { answerPending, pendingHint } from "./memory-screen.ts";
import { effortLabel } from "./model-ui.ts";
import type { Kit } from "./providers/kit.ts";

type EventOf<E extends EngineEvent["ev"]> = Extract<EngineEvent, { ev: E }>;
export interface CrewPort {
  id?: string;
  name?: string;
  ask<E extends EngineEvent["ev"]>(ev: E, ...cmds: object[]): Promise<EventOf<E> | string>;
  follow?<E extends EngineEvent["ev"]>(ev: E, cmd: object, on: (e: EventOf<E>) => void): () => void;
}

type TeamNote = Extract<EngineEvent, { ev: "memory.pending" }>["items"][number];
export interface CrewScreen { ports(): Promise<CrewPort[]>; others?: () => void }

interface Held { port: CrewPort; items: AgentInfo[]; teams: TeamInfo[]; models: AgentModelInfo[]; asks: AgentAskInfo[]; feed: TeamFeedLine[]; problem?: string }
interface FeedAt { computer: string; line: TeamFeedLine }
interface Row extends Choice { open(): Promise<unknown> }

const NO_OWNER = "No owner";
const FEED_SHOWN = 30;
type OpenStatus = Exclude<TeamTaskStatus, "deleted">;
const STATUSES = Object.entries(TASK_STATUS_WORDS) as [OpenStatus, string][];

const ago = (ms: number): string => { const m = Math.max(0, Math.round((Date.now() - ms) / 60_000)); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const nameOn = (port: CrewPort, name: string): string => (port.name ? `${name} on ${port.name}` : name);
const hintOf = (a: AgentInfo, reachable = true): string => [...(a.role ? [a.role] : []), ...(a.leader ? ["Leader"] : []), agentState(a, reachable)].join(", ");
const onOff = (on: boolean): string => (on ? "On" : "Off");
const REPLIES = Object.entries(AGENT_REPLY_WORDS) as [string, string][];
const unquoted = (path: string): string => path.trim().replace(/^(["'])(.*)\1$/, "$2");
const idOf = (port: CrewPort): string => port.id ?? "";
const portOf = (held: readonly Held[], computer: string): Held | undefined => held.find((h) => idOf(h.port) === computer);
const merged = (held: readonly Held[]): { teams: CrewTeam[]; loose: CrewMember[] } => mergeCrews(held.filter((h) => h.problem === undefined).map((h) => ({ id: idOf(h.port), items: h.items, teams: h.teams })));
const nameOf = (held: readonly Held[], x: CrewMember): string => { const h = portOf(held, x.computer); return h && !x.unresolved ? nameOn(h.port, x.agent.name) : x.agent.name; };

async function load(port: CrewPort): Promise<Held> {
  const got = await port.ask("agents", { cmd: "agents.list" });
  if (typeof got === "string") return { port, items: [], teams: [], models: [], asks: [], feed: [], problem: got };
  const asks = await port.ask("agent.asks", { cmd: "agents.list" });
  const feed = await port.ask("agents.feed", { cmd: "agents.feed" });
  return { port, items: got.items, teams: got.teams, models: got.models ?? [], asks: typeof asks === "string" ? [] : asks.items, feed: typeof feed === "string" ? [] : feed.items };
}

export const agentLines = (items: readonly AgentInfo[]): string => (items.length ? items.map((a) => `${a.name}: ${hintOf(a)}`).join("\n") : "No agents yet.");

export async function crewScreen(k: Kit, s: CrewScreen): Promise<void> {
  for (let at = 0; ; ) {
    const held = await Promise.all((await s.ports()).map(load));
    const local = held[0];
    if (!local || (local.problem !== undefined && !local.port.name)) { k.say(local?.problem ?? AGENT_STATE_WORDS.away); return; }
    const rows = topRows(k, held, local, s);
    const picked = await k.choose("Which agent?", "Agents", rows, { at });
    if (picked === undefined) return;
    at = picked;
    if (s.others && picked === rows.length - 1) { s.others(); return; }
    await rows[picked]!.open();
  }
}

const reachable = (held: readonly Held[]): Held[] => held.filter((h) => h.problem === undefined);
const ownFeed = (held: readonly Held[]): FeedAt[] => reachable(held).flatMap((h) => h.feed.map((line) => ({ computer: idOf(h.port), line }))).sort((a, b) => b.line.at - a.line.at);

const allMembers = (held: readonly Held[]): CrewMember[] => { const m = merged(held); return [...m.loose, ...m.teams.flatMap((t) => t.members)].filter((x) => !x.unresolved); };

function topRows(k: Kit, held: readonly Held[], local: Held, s: CrewScreen): Row[] {
  const memberRow = (x: CrewMember, indent: string): Row => ({ label: `${indent}${nameOf(held, x)}`, hint: hintOf(x.agent, portOf(held, x.computer)?.problem === undefined), open: () => member(k, held, x) });
  const { teams, loose } = merged(held);
  const asks = asksOf(held);
  const rows: Row[] = [...(asks.length ? [{ label: "Requests", hint: `${asks.length} waiting`, open: () => requests(k, asks) }] : []), ...[...teams].sort((a, b) => a.name.localeCompare(b.name)).flatMap((t) => {
    const home = portOf(held, t.computer)!;
    return [{ label: `${nameOn(home.port, t.name)} team`, hint: `${t.members.length} member${t.members.length === 1 ? "" : "s"}`, open: () => team(k, held, home.port, t.name) }, ...t.members.map((x) => memberRow(x, "  "))];
  })];
  rows.push(...loose.map((x) => memberRow(x, "")));
  rows.push(...held.filter((h) => h.problem !== undefined).map((h) => ({ label: h.port.name ?? "", hint: AGENT_STATE_WORDS.away, open: async () => { k.note.push(h.problem!); } })));
  rows.push({ label: "Add an agent", open: () => edit(k, local) });
  const on = reachable(held).filter((h) => h.items.some((a) => a.on && !awayAgentOf(a.id)));
  if (on.length) rows.push({ label: "Stop all agents", open: () => stopAll(k, held) });
  const feed = ownFeed(held);
  if (feed.length) rows.push({ label: "Activity", hint: feedSentence(feed[0]!.line, ""), open: () => activity(k, held, "", reachable(held).map((h) => ({ port: h.port, ev: "agents.feed" as const, cmd: { cmd: "agents.feed" } })), allMembers(held)) });
  if (s.others) rows.push({ label: "Agents on other computers", open: async () => undefined });
  return rows;
}

type Asked = { port: CrewPort; ask: AgentAskInfo };
const asksOf = (held: readonly Held[]): Asked[] => held.flatMap((h) => h.asks.map((ask) => ({ port: h.port, ask })));

async function requests(k: Kit, asks: readonly Asked[]): Promise<void> {
  const picked = await k.choose("Requests", "Requests", asks.map(({ ask }) => ({ label: askSentence(ask), ...(ask.text ? { hint: ask.text.split("\n")[0]! } : {}) })));
  const asked = picked === undefined ? undefined : asks[picked];
  if (!asked) return;
  if (!personMayAnswer(asked.ask)) { k.note.push(askSentence(asked.ask)); return; }
  const answer = await k.choose(askSentence(asked.ask), askSentence(asked.ask), [{ label: "Refuse" }, { label: "Approve" }], { body: (asked.ask.text ?? "").split("\n") });
  if (answer !== undefined) await say(k, asked.port, { cmd: "agent.answer", id: asked.ask.id, accept: answer === 1 });
}

async function member(k: Kit, held: readonly Held[], x: CrewMember, team?: { port: CrewPort; name: string }): Promise<void> {
  const home = portOf(held, x.computer);
  const at = awayAgentOf(x.slot.id);
  const reachable = home && !x.unresolved && home.problem === undefined;
  const a = x.agent;
  const acts: Row[] = [
    ...(reachable ? [
      { label: a.on ? "Turn off" : "Turn on", open: () => changeAgents(k, home.port, { cmd: a.on ? "agent.stop" : "agent.wake", id: a.id }) },
      { label: "Send a message", open: () => message(k, home.port, a.name) },
      { label: "Edit", open: () => edit(k, home, a) },
      { label: "Remove", open: () => changeAgents(k, home.port, { cmd: "agent.remove", id: a.id }) },
    ] : []),
    ...(team && at ? [{ label: "Remove from the team", open: () => say(k, team.port, { cmd: "team.member.remove", team: team.name, computer: at.computer, agent: at.id }) }] : []),
  ];
  if (!acts.length) { k.note.push(`${nameOf(held, x)}: ${AGENT_STATE_WORDS.away}`); return; }
  const picked = await k.choose(a.name, nameOf(held, x), acts, { body: a.soul ? [k.dim(a.soul.split("\n")[0]!)] : [] });
  if (picked !== undefined) await acts[picked]!.open();
}

async function say(k: Kit, port: CrewPort, cmd: object): Promise<boolean> {
  const got = await port.ask("notice", cmd);
  k.note.push(typeof got === "string" ? got : got.msg);
  return typeof got !== "string";
}

async function changeAgents(k: Kit, port: CrewPort, cmd: object): Promise<boolean> {
  const got = await port.ask("agents", cmd);
  if (typeof got === "string") k.note.push(got);
  return typeof got !== "string";
}

async function message(k: Kit, port: CrewPort, to: string): Promise<void> {
  const text = await k.text(`Message to ${to}`, k.frame(`Message to ${to}`));
  if (text) await say(k, port, { cmd: "agent.message", to, text });
}

async function skillsOf(port: CrewPort): Promise<string[]> {
  const got = await port.ask("plugins", { cmd: "plugins" });
  return typeof got === "string" ? [] : got.items.filter((x) => x.kind === "skill" && SKILL_NAME.test(x.name)).map((x) => x.name);
}

function pictureFile(k: Kit, typed: string): string | undefined {
  const path = unquoted(typed);
  try {
    if (statSync(path).size > AGENT_PICTURE_MOST) { k.note.push(PICTURE_TOO_BIG); return undefined; }
    return readFileSync(path).toString("base64");
  } catch { k.note.push(`Could not read ${path}.`); return undefined; }
}

async function chooseSkills(k: Kit, offered: readonly string[], chosen: string[]): Promise<string[]> {
  for (let at = 0; ; ) {
    const picked = await k.choose("Skills", "Skills", offered.map((name) => ({ label: name, hint: onOff(chosen.includes(name)) })), { at });
    if (picked === undefined) return chosen;
    at = picked;
    const name = offered[picked]!;
    chosen = chosen.includes(name) ? chosen.filter((x) => x !== name) : [...chosen, name];
  }
}

async function edit(k: Kit, home: Held, a?: AgentInfo): Promise<void> {
  const { port, models } = home, title = a ? "Edit" : "Add an agent";
  let f = agentFormOf(a), pictured = Boolean(a?.picture);
  if (!a) { const name = await k.text("Name", k.frame(title)); if (!name) return; f.name = name; }
  const skills = [...new Set([...(await skillsOf(port)), ...f.skills])];
  const type = async (field: "name" | "soul" | "role" | "team" | "folder", label: string): Promise<void> => { const got = await k.text(label, k.frame(title), f[field]); if (got !== undefined) f[field] = got; };
  const pick = async (label: string, items: readonly [string, string][], now: string): Promise<string | undefined> => {
    const at = await k.choose(label, label, items.map(([, l]) => ({ label: l })), { at: Math.max(0, items.findIndex(([v]) => v === now)) });
    return at === undefined ? undefined : items[at]![0];
  };
  const labelOf = (items: readonly [string, string][], now: string): string => items.find(([v]) => v === now)?.[1] ?? now;
  const setPicture = async (agent: AgentInfo): Promise<void> => {
    const typed = await k.text("Picture", k.frame(title));
    const data = typed ? pictureFile(k, typed) : undefined;
    if (data && (await changeAgents(k, port, { cmd: "agent.picture.set", id: agent.id, data }))) pictured = true;
  };
  const pictureRows = (agent: AgentInfo): Row[] => [
    { label: "Picture", open: () => setPicture(agent) },
    ...(pictured ? [{ label: "Remove the picture", open: async () => { if (await changeAgents(k, port, { cmd: "agent.picture.clear", id: agent.id })) pictured = false; } }] : []),
  ];
  for (let at = 0; ; ) {
    const choices = modelChoices(models, f.model);
    const efforts: [string, string][] = [["", AUTO_WORD], ...effortChoices(models, f.model, f.effort).map((e): [string, string] => [e, effortLabel(e)])];
    const rows: Row[] = [
      { label: "Name", hint: f.name, open: () => type("name", "Name") },
      { label: "Who it is and how it works", hint: f.soul.split("\n")[0]!, open: () => type("soul", "Who it is and how it works") },
      { label: "Role", hint: f.role, open: () => type("role", "Role") },
      ...(a ? pictureRows(a) : []),
      { label: "Team", hint: f.team, open: () => type("team", "Team") },
      ...(f.team.trim() ? [{ label: "Leads the team", hint: onOff(f.leader), open: async () => { f.leader = !f.leader; } }] : []),
      { label: "Folder", hint: f.folder, open: () => type("folder", "Folder") },
      { label: "When it finishes", hint: AGENT_REPLY_WORDS[replyChoice(f.reply)], open: async () => { const v = await pick("When it finishes", REPLIES, replyChoice(f.reply)); if (v) f.reply = v; } },
      { label: "Model", hint: labelOf(choices, f.model), open: async () => { const v = await pick("Model", choices, f.model); if (v !== undefined) f = withModel(f, models, v); } },
      { label: "Effort", hint: labelOf(efforts, f.effort), open: async () => { const v = await pick("Effort", efforts, f.effort); if (v !== undefined) f.effort = v as typeof f.effort; } },
      { label: "Plans first", hint: onOff(f.plan), open: async () => { f.plan = !f.plan; } },
      ...(skills.length ? [{ label: "Skills", hint: f.skills.join(", "), open: async () => { f.skills = await chooseSkills(k, skills, f.skills); } }] : []),
    ];
    const picked = await k.choose(title, a ? nameOn(port, a.name) : title, [...rows, { label: "Save", open: async () => undefined }], { at });
    if (picked === undefined) return;
    at = picked;
    if (picked === rows.length) { await changeAgents(k, port, agentSaveOf(f, a)); return; }
    await rows[picked]!.open();
  }
}

async function team(k: Kit, before: readonly Held[], port: CrewPort, name: string): Promise<void> {
  for (let at = 0; ; ) {
    const held = await Promise.all(before.map((h) => load(h.port)));
    const members = merged(held).teams.find((t) => t.computer === idOf(port) && t.name === name)?.members ?? [];
    const feed = await port.ask("team.feed", { cmd: "team.feed", team: name });
    const tasks = await port.ask("team.tasks", { cmd: "team.tasks", team: name });
    const said = await port.ask("team.conversation", { cmd: "team.conversation", team: name });
    if (typeof feed === "string" || typeof tasks === "string" || typeof said === "string") { k.note.push([feed, tasks, said].find((x): x is string => typeof x === "string")!); return; }
    const last = said.items.at(-1);
    const notes = await waitingNotes(k, port, name);
    const asks = asksOf(held).filter((a) => members.some((x) => x.computer === idOf(a.port) && (x.agent.id === a.ask.id || x.slot.id === a.ask.id)));
    const shown = tasks.items.filter((t) => t.status !== "deleted");
    const rows: Row[] = [
      ...(asks.length ? [{ label: "Requests", hint: `${asks.length} waiting`, open: () => requests(k, asks) }] : []),
      ...(notes.length ? [{ label: "Team memory", hint: `${notes.length} waiting`, open: () => teamNotes(k, port, notes) }] : []),
      { label: "Members", hint: members.map((x) => (x.agent.leader ? `${nameOf(held, x)} (leader)` : nameOf(held, x))).join(", "), open: () => pickMember(k, held, port, name, members) },
      { label: "Tasks", hint: `${shown.length} task${shown.length === 1 ? "" : "s"}`, open: () => taskList(k, port, name, members) },
      { label: "Activity", hint: feed.items.length ? feedSentence(feed.items.at(-1)!, name) : "No activity yet.", open: () => activity(k, held, name, [{ port, ev: "team.feed", cmd: { cmd: "team.feed", team: name } }], members, true) },
      { label: "Conversation", hint: last ? `${speakerName(last.from)}: ${last.text.split("\n")[0]!}` : "No messages yet.", open: () => conversation(k, port, name) },
    ];
    const picked = await k.choose(`${name} team`, `${nameOn(port, name)} team`, rows, { at });
    if (picked === undefined) return;
    at = picked;
    await rows[picked]!.open();
  }
}

async function pickMember(k: Kit, held: readonly Held[], port: CrewPort, name: string, members: readonly CrewMember[]): Promise<void> {
  const inside = new Set(members.map((x) => `${x.computer}:${x.agent.id}`));
  const outsiders = held.filter((h) => h.port === port || (h.port.id !== undefined && idOf(h.port) !== idOf(port))).flatMap((h) => h.items.filter((a) => !awayAgentOf(a.id) && !inside.has(`${idOf(h.port)}:${a.id}`)).map((a) => ({ h, a })));
  const rows: Row[] = [
    ...members.map((x) => ({ label: nameOf(held, x), hint: hintOf(x.agent), open: () => member(k, held, x, { port, name }) })),
    ...(outsiders.length ? [{ label: "Add a member", open: () => addMember(k, port, name, outsiders) }] : []),
  ];
  const picked = await k.choose("Members", "Members", rows);
  if (picked !== undefined) await rows[picked]!.open();
}

async function addMember(k: Kit, port: CrewPort, team: string, outsiders: readonly { h: Held; a: AgentInfo }[]): Promise<void> {
  const picked = await k.choose("Add a member", "Add a member", outsiders.map(({ h, a }) => ({ label: h.port === port ? a.name : nameOn(h.port, a.name) })));
  const chosen = picked === undefined ? undefined : outsiders[picked];
  if (!chosen) return;
  if (chosen.h.port === port) await changeAgents(k, port, agentSaveOf({ ...agentFormOf(chosen.a), team, leader: false }, chosen.a));
  else await say(k, port, { cmd: "team.member.add", team, computer: idOf(chosen.h.port), agent: chosen.a.id });
}

async function waitingNotes(k: Kit, port: CrewPort, team: string): Promise<TeamNote[]> {
  const got = await port.ask("memory.pending", { cmd: "memory.pending" });
  if (typeof got === "string") { k.note.push(got); return []; }
  return teamScoped(got.items, team);
}

async function teamNotes(k: Kit, port: CrewPort, notes: readonly TeamNote[]): Promise<void> {
  const picked = await k.choose("Team memory", "Team memory", notes.map((n) => ({ label: n.text, hint: pendingHint(n) })));
  const note = picked === undefined ? undefined : notes[picked];
  if (!note) return;
  const action = await answerPending(k, note);
  if (action) await port.ask("memory.pending", { cmd: "memory.pending", action, id: note.id });
}

function listen<E extends EngineEvent["ev"]>(port: CrewPort, ev: E, cmd: object, on: (e: EventOf<E>) => void): () => void {
  if (port.follow) return port.follow(ev, cmd, on);
  void port.ask(ev, cmd).then((got) => { if (typeof got !== "string") on(got); });
  return () => undefined;
}

async function conversation(k: Kit, port: CrewPort, name: string): Promise<void> {
  let said: TeamSaid[] = [];
  const stop = listen(port, "team.conversation", { cmd: "team.conversation", team: name }, (e) => { if (e.team === name) said = e.added ? [...said, ...e.items] : e.items; });
  const body = (): string[] => (said.length ? said.slice(-FEED_SHOWN).map((l) => `${speakerName(l.from)}: ${l.text}`) : ["No messages yet."]);
  const rows = [{ label: TEAM_MESSAGE_HINT }];
  try {
    for (;;) {
      if ((await k.choose("Conversation", `${name} team`, rows, { body: body(), live: () => ({ rows, body: body() }) })) === undefined) return;
      const text = await k.text(`Message to the ${name} team`, k.frame(TEAM_MESSAGE_HINT));
      if (text) await say(k, port, { cmd: "team.say", team: name, text });
    }
  } finally { stop(); }
}

async function stopAll(k: Kit, held: readonly Held[]): Promise<void> {
  const on = (h: Held): number => h.items.filter((a) => a.on && !awayAgentOf(a.id)).length;
  const asked = await Promise.all(reachable(held).filter((h) => on(h) > 0).map(async (h) => ({ h, got: await h.port.ask("notice", { cmd: "agents.stop" }) })));
  const failed = asked.filter((x) => typeof x.got === "string");
  for (const x of failed) if (!x.h.port.name) k.note.push(x.got as string);
  const unreachable = [...failed.map((x) => x.h), ...held.filter((h) => h.problem !== undefined)].flatMap((h) => (h.port.name ? [h.port.name] : []));
  k.note.push(stopAllSaid(asked.filter((x) => typeof x.got !== "string").reduce((n, x) => n + on(x.h), 0), unreachable));
}

async function chooseOwner(k: Kit, members: readonly CrewMember[]): Promise<string | undefined> {
  const picked = await k.choose("Owner", "Owner", [{ label: NO_OWNER }, ...members.map((x) => ({ label: x.agent.name }))]);
  return picked === undefined ? undefined : picked === 0 ? "" : members[picked - 1]!.slot.id;
}

function taskHint(t: TeamTaskInfo, all: readonly TeamTaskInfo[], members: readonly CrewMember[]): string {
  return [TASK_STATUS_WORDS[t.status as OpenStatus], members.find((x) => x.slot.id === t.owner)?.agent.name ?? NO_OWNER, waitingOn(t, all)].filter(Boolean).join(", ");
}

async function taskList(k: Kit, port: CrewPort, name: string, members: readonly CrewMember[]): Promise<void> {
  for (let at = 0; ; ) {
    const got = await port.ask("team.tasks", { cmd: "team.tasks", team: name });
    if (typeof got === "string") { k.note.push(got); return; }
    const shown = got.items.filter((t) => t.status !== "deleted");
    const rows = [...shown.map((t) => ({ label: `${t.number}. ${t.subject}`, hint: taskHint(t, got.items, members) })), { label: "Add a task" }];
    const picked = await k.choose("Tasks", "Tasks", rows, { at });
    if (picked === undefined) return;
    at = picked;
    const task = shown[picked];
    if (task) await changeTask(k, port, name, task, members);
    else await addTask(k, port, name, members);
  }
}

async function addTask(k: Kit, port: CrewPort, name: string, members: readonly CrewMember[]): Promise<void> {
  const subject = await k.text("What to do", k.frame("Add a task"));
  if (!subject) return;
  const owner = await chooseOwner(k, members);
  if (owner !== undefined) await say(k, port, { cmd: "team.task.add", team: name, subject, ...(owner ? { owner } : {}) });
}

async function changeTask(k: Kit, port: CrewPort, name: string, task: TeamTaskInfo, members: readonly CrewMember[]): Promise<void> {
  const act = await k.choose(task.subject, `${task.number}. ${task.subject}`, [{ label: "Assign" }, { label: "Change status" }, { label: "Remove" }], { body: task.body ? [task.body] : [] });
  if (act === undefined) return;
  const update = async (change: object): Promise<void> => {
    const done = await port.ask("team.tasks", { cmd: "team.task.update", team: name, number: task.number, ...change }, { cmd: "team.tasks", team: name });
    if (typeof done === "string") k.note.push(done);
  };
  if (act === 0) { const owner = await chooseOwner(k, members); if (owner !== undefined) await update({ owner }); return; }
  if (act === 2) { await update({ status: "deleted" }); return; }
  const picked = await k.choose("Status", "Status", STATUSES.map(([, label]) => ({ label })));
  if (picked !== undefined) await update({ status: STATUSES[picked]![0] });
}

type FeedSource = { port: CrewPort; ev: "agents.feed" | "team.feed"; cmd: object };

async function activity(k: Kit, held: readonly Held[], team: string, sources: readonly FeedSource[], members: readonly CrewMember[], slotNames = false): Promise<void> {
  const got = new Map<string, TeamFeedLine[]>();
  const take = (computer: string, items: readonly TeamFeedLine[], added?: true): void => { got.set(computer, added ? [...(got.get(computer) ?? []), ...items] : [...items]); };
  const stops = sources.map(({ port, ev, cmd }) => listen(port, ev, cmd, (e) => { if (e.ev === "agents.feed" || e.team === team) take(idOf(port), e.items, e.added); }));
  const view = () => {
    const lines: FeedAt[] = [...got].flatMap(([computer, items]) => items.map((line) => ({ computer, line }))).reverse().sort((a, b) => b.line.at - a.line.at).slice(0, FEED_SHOWN);
    const running = new Map([...new Set(lines.map((l) => l.computer))].flatMap((computer) => [...stoppable(lines.filter((l) => l.computer === computer).map((l) => l.line), members.filter((x) => x.computer === computer).map((x) => ({ name: slotNames ? x.slot.name : x.agent.name, busy: x.agent.busy, member: x })))]));
    const rows = lines.length ? lines.map(({ line }) => ({ label: [feedSentence(line, team), feedDetail(line)].filter(Boolean).join(": "), hint: `${ago(line.at)}${running.has(line) ? `, ${paint(k.color, "yellow", "Enter to stop")}` : ""}` })) : [{ label: "No activity yet." }];
    return { lines, running, rows };
  };
  let shown = view();
  try {
    const picked = await k.choose("Activity", "Activity", shown.rows, { live: () => { shown = view(); return { rows: shown.rows }; } });
    const line = picked === undefined ? undefined : shown.lines[picked];
    const running = line ? shown.running.get(line.line) : undefined;
    if (running && (await k.confirm(`Stop ${running.name}?`, `Stop ${running.name}?`, "Stop", "Keep going"))) {
      const home = portOf(held, running.member.computer);
      if (home) await changeAgents(k, home.port, { cmd: "agent.stop", id: running.member.agent.id });
    }
  } finally { stops.forEach((stop) => stop()); }
}
