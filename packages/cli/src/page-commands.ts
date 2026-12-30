import { replyOf, type MediaShelf, type MemoryPaths, type TeamBook } from "@navvied/engine";
import type { AgentDesk, AwaySaid } from "./agent-desk.ts";
import type { Command, EngineEvent } from "@navvied/protocol";
import { a2aList, addPeer, addToken, removePeer, revokeToken } from "./a2a-admin.ts";
import { PeerTokens } from "./a2a-tokens.ts";
import { a2aTokensPath, configPath, personalFolder, type Env } from "./config.ts";
import { addNote, changeNote, exportNotes, extractSetting, importable, importFrom, memoryPage, restoreNote, retireNote, skillShelf, undoNote, unretireNote, type MemoryAt } from "./page-memory.ts";
import { pluginInstall } from "./plugin-install.ts";
import { pluginPlaces } from "./plugins.ts";
import { ONLY_ON_A_COMPUTER } from "./providers.ts";
import type { ImportPlace } from "./presets.ts";
import { lookRefusal, saveLook } from "./look.ts";
import { currentTheme } from "./theme.ts";

export interface PageDeps {
  env: Env;
  flag?: string;
  memory: () => MemoryPaths;
  shelf: MediaShelf;
  inCloud: () => boolean;
  plugins: () => EngineEvent;
  today: () => string;
  importPlace: () => ImportPlace;
  fetch?: typeof fetch;
  agents?: Agents;
}

export interface Answered { say: EngineEvent[]; reply: EngineEvent[] }

const error = (msg: string): Answered => ({ say: [], reply: [{ ev: "error", msg }] });
const said = (...say: EngineEvent[]): Answered => ({ say, reply: [] });
const done = (say: EngineEvent[]): Promise<Answered> => Promise.resolve({ say, reply: [{ ev: "memory.done" }] });
export const memoryAt = (d: Pick<PageDeps, "memory" | "importPlace">): MemoryAt => { const place = d.importPlace(); return { paths: d.memory(), cwd: place.cwd, folder: place.folder }; };

export function pageCommand(cmd: Command, d: PageDeps): Answered | Promise<Answered> | undefined {
  const config = configPath(d.env, d.flag);
  switch (cmd.cmd) {
    case "media.read": {
      const got = d.shelf.read(cmd.id, cmd.offset, cmd.length);
      if ("error" in got) return error(got.error);
      return { say: [], reply: [{ ev: "media", id: cmd.id, mime: got.ref.mime, bytes: got.ref.bytes, offset: got.offset, data: got.data.toString("base64"), done: got.done }] };
    }
    case "agents.list": case "agents.stop": case "agents.feed": case "agent.save": case "agent.remove": case "agent.wake": case "agent.stop": case "agent.message": case "agent.answer": case "agent.remote": case "agent.picture.set": case "agent.picture.clear": case "agent.picture.read":
      return d.agents ? agentCommand(cmd, d.agents) : error(NO_AGENTS_HERE);
    case "team.tasks": case "team.feed": case "team.conversation": case "team.say": case "team.task.add": case "team.task.update": case "team.member.add": case "team.member.remove":
      return d.agents ? teamCommand(cmd, d.agents) : error(NO_AGENTS_HERE);
    case "a2a.list": return d.inCloud() ? error(ONLY_ON_A_COMPUTER) : said(a2aList(d));
    case "a2a.peer.add": case "a2a.peer.remove": case "a2a.token.add": case "a2a.token.revoke": {
      if (d.inCloud()) return error(ONLY_ON_A_COMPUTER);
      const tokens = new PeerTokens(a2aTokensPath(d.env));
      const done = cmd.cmd === "a2a.peer.add" ? addPeer(d, cmd) : cmd.cmd === "a2a.peer.remove" ? removePeer(d, cmd.name) : cmd.cmd === "a2a.token.revoke" ? revokeToken(tokens, cmd.name) : addToken(tokens, cmd.name);
      if (!done.ok) return error(done.error);
      return { say: [a2aList(d)], reply: cmd.cmd === "a2a.token.add" ? [{ ev: "a2a.token", name: cmd.name, token: (done.value as { token: string }).token }] : [] };
    }
    case "memory.importable": { if (d.inCloud()) return error(ONLY_ON_A_COMPUTER); const place = d.importPlace(); return said(importable(place, d.memory(), skillShelf(d.env, place.folder))); }
    case "memory.import": { if (d.inCloud()) return error(ONLY_ON_A_COMPUTER); const place = d.importPlace(); return { say: importFrom(d.memory(), place, cmd.from, d.today(), skillShelf(d.env, place.folder)), reply: [] }; }
    case "memory.export": return { say: [], reply: [exportNotes(d.importPlace())] };
    case "memory.list": { const { cmd: _cmd, ...ask } = cmd; return { say: [], reply: [memoryPage(memoryAt(d), ask)] }; }
    case "memory.add": return done(addNote(memoryAt(d), cmd.scope, cmd.text, d.today(), cmd.record));
    case "memory.edit": return done(changeNote(memoryAt(d), { id: cmd.id, scope: cmd.scope, text: cmd.text, ...(cmd.record ? { record: cmd.record } : {}), ...(cmd.to ? { to: cmd.to } : {}) }, d.today()));
    case "memory.forget": return done(changeNote(memoryAt(d), { id: cmd.id, scope: cmd.scope }, d.today()));
    case "memory.retire": return done(retireNote(memoryAt(d), cmd.id, cmd.scope, d.today()));
    case "memory.unretire": return done(unretireNote(memoryAt(d), cmd.id, cmd.scope, cmd.file, d.today()));
    case "memory.undo": return done(undoNote(memoryAt(d), cmd.id, cmd.at));
    case "memory.restore": return done(restoreNote(memoryAt(d), cmd.id, cmd.at));
    case "look.set": {
      const refusal = lookRefusal(cmd, currentTheme());
      if (refusal) return error(refusal);
      const saved = saveLook(config, d.env, cmd);
      if (!saved.ok) return error(saved.error);
      const look: EngineEvent = { ev: "look", theme: saved.theme.name, accent: saved.theme.accent };
      return { say: [look], reply: [look] };
    }
    case "memory.extract": {
      const got = extractSetting(config, d.env, cmd.mode);
      return got.ok ? said(got.value) : error(got.error);
    }
    case "plugin.install": {
      if (d.inCloud()) return error(ONLY_ON_A_COMPUTER);
      return pluginInstall(cmd, pluginPlaces(personalFolder(d.env, d.flag)), d.fetch).then((a): Answered => ({ say: a.state === "done" ? [d.plugins()] : [], reply: [a] }));
    }
    default: return undefined;
  }
}

const NO_AGENTS_HERE = "Named agents live on a computer, not in the cloud.";

export interface Agents { teams: TeamBook; desk: AgentDesk; computer?: string }

function agentCommand(cmd: Extract<Command, { cmd: `agent${string}` }>, a: Agents): Answered | Promise<Answered> {
  const told = (msg: string): Answered => ({ say: [a.desk.event()], reply: [{ ev: "notice", msg }] });
  const notice = (msg: string | Promise<string>): Answered | Promise<Answered> => (typeof msg === "string" ? told(msg) : msg.then(told));
  const fromAway = (said: Promise<AwaySaid>): Promise<Answered> => said.then((r) => (r.ok ? told(r.msg) : error(r.msg)));
  const person = a.desk.screen();
  switch (cmd.cmd) {
    case "agents.list": return said(a.desk.event(), a.desk.asksEvent());
    case "agents.feed": return said(a.desk.feed());
    case "agents.stop": return told(a.desk.stopEvery());
    case "agent.picture.set": { const refused = a.desk.setPicture(cmd.id, Buffer.from(cmd.data, "base64")); return refused ? error(refused) : said(a.desk.event()); }
    case "agent.picture.clear": { const refused = a.desk.clearPicture(cmd.id); return refused ? error(refused) : said(a.desk.event()); }
    case "agent.picture.read": { const got = a.desk.picture(cmd.id); return typeof got === "string" ? error(got) : { say: [], reply: [got] }; }
    case "agent.save": {
      const reply = replyOf(cmd.reply);
      const saved = a.desk.save({ ...(cmd.id ? { id: cmd.id } : {}), name: cmd.name, soul: cmd.soul, ...(cmd.role ? { role: cmd.role } : {}), ...(cmd.skills ? { skills: cmd.skills } : {}), ...(cmd.model ? { model: cmd.model } : {}), ...(cmd.effort ? { effort: cmd.effort } : {}), ...(cmd.folder ? { folder: cmd.folder } : {}), ...(reply ? { reply } : {}), ...(cmd.plan ? { plan: true } : {}), ...(cmd.team ? { team: cmd.team } : {}), ...(cmd.leader ? { leader: true } : {}) });
      if (!saved.ok) return error(saved.error);
      return said(a.desk.event());
    }
    case "agent.remove": { const removed = a.desk.remove(cmd.id); return removed.ok ? told(removed.msg) : error(removed.msg); }
    case "agent.wake": { const found = a.desk.find(cmd.id); return found ? notice(person.act({ action: "wake", to: found.id })) : error("That agent is gone."); }
    case "agent.stop": return told(a.desk.screenStop(cmd.id, cmd.kind ?? "agent"));
    case "agent.message": return cmd.from ? fromAway(a.desk.receive({ from: cmd.from, ...(cmd.sender ? { sender: cmd.sender } : {}), ...(cmd.caps ? { caps: cmd.caps } : {}), ...(cmd.thread ? { thread: cmd.thread } : {}), to: cmd.to, text: cmd.text, ...(cmd.path ? { path: cmd.path } : {}), ...(cmd.circle ? { circle: true as const } : {}), ...(cmd.covers ? { covers: cmd.covers } : {}), ...(cmd.reply ? { reply: true } : {}), ...(cmd.messageKind ? { kind: cmd.messageKind } : {}), ...(cmd.approved !== undefined ? { approved: cmd.approved } : {}), ...(cmd.team ? { team: cmd.team } : {}), ...(cmd.context ? { context: cmd.context } : {}) }, a.computer)) : notice(person.act({ action: "message", to: cmd.to, text: cmd.text }));
    case "agent.remote": { const { cmd: _cmd, ...request } = cmd; return fromAway(a.desk.remote(request, a.computer)); }
    case "agent.answer": return notice(a.desk.answer(cmd.id, cmd.accept, cmd.text));
  }
}

function teamCommand(cmd: Extract<Command, { cmd: `team.${string}` }>, a: Agents): Answered | Promise<Answered> {
  switch (cmd.cmd) {
    case "team.tasks": return said({ ev: "team.tasks", team: cmd.team, items: a.desk.tasks(cmd.team) });
    case "team.feed": return said({ ev: "team.feed", team: cmd.team, items: a.teams.feed(cmd.team) });
    case "team.conversation": return said(a.desk.teamConversation(cmd.team));
    case "team.say": return { say: [], reply: [{ ev: "notice", msg: a.desk.teamSay(cmd.team, cmd.text) }] };
    case "team.member.add": case "team.member.remove": return a.desk.teamMember(cmd.cmd === "team.member.add", cmd.team, cmd.computer, cmd.agent).then((r) => (r.ok ? { say: [a.desk.event()], reply: [{ ev: "notice", msg: r.msg }] } : error(r.msg)));
    case "team.task.add": return { say: [], reply: [{ ev: "notice", msg: a.desk.taskAdd(cmd.team, cmd) }] };
    case "team.task.update": { const refused = a.desk.taskEdit(cmd.team, cmd.number, cmd); return refused ? error(refused) : { say: [], reply: [] }; }
  }
}

