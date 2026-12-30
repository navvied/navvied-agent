import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { AGENT_ID as ID, AGENT_PICTURE_MOST, AGENT_SKILLS_MOST, EFFORTS, PICTURE_KIND, PICTURE_TOO_BIG, SKILL_NAME, classifyFile, type AgentMessageKind, type Effort, type TeamContextLine } from "@navvied/protocol";
import { isStillRunning, isThisProcess, thisProcess, type ProcessIdentity } from "./process-identity.ts";
import { lockedChange, stateChanged, writeAtomically } from "./state-file.ts";

export const AGENT_FILE = "AGENT.md";
const INBOX_FILE = "inbox.jsonl";
const PICTURE_FILE = "picture";
const VERSION_FILE = ".version";
const NAME_MOST = 40;
const SOUL_MOST = 12_000;

export type Reply = "answer" | "silent" | { forward: string };
export type AgentAction = "wake" | "stop" | "assign" | "message";

export interface AgentProfile {
  id: string;
  name: string;
  soul: string;
  role?: string;
  skills?: string[];
  model?: string;
  effort?: Effort;
  folder?: string;
  reply?: Reply;
  plan?: boolean;
}
export interface NamedAgent extends AgentProfile { team?: string; leader?: boolean }

export interface Team { name: string; leader?: string; members: string[] }
export interface AgentMessage { from: string; to: string; text: string; thread: string; reply: boolean; sender?: string; path?: string[]; circle?: true; serves?: string[]; covers?: string[]; about?: string[]; wakes?: true; waits?: true; stopped?: true; said?: string[]; caps?: string[]; interrupted?: true; resumes?: true; key?: string; tries?: number; held?: ProcessIdentity; team?: string; context?: TeamContextLine[]; kind?: AgentMessageKind | "note"; approved?: boolean }
export type Saved = { ok: true; value: AgentProfile } | { ok: false; error: string };
export interface AgentPicture { mime: string; data: Buffer }

export const replyText = (r: Reply): string => (typeof r === "string" ? r : `forward:${r.forward}`);
export const replyOf = (text: string | undefined): Reply | undefined => {
  if (text === "answer" || text === "silent") return text;
  const to = /^forward:(.+)$/.exec(text ?? "")?.[1]?.trim();
  return to ? { forward: to } : undefined;
};
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const messagesIn = (file: string): AgentMessage[] => readFileSync(file, "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as AgentMessage]; } catch { return []; } });
const linesOf = (messages: readonly AgentMessage[]): string => messages.map((m) => `${JSON.stringify(m)}\n`).join("");
const isFree = ({ held }: AgentMessage): boolean => !held || isThisProcess(held) || !isStillRunning(held);
const oneLine = (t: string): string => t.replace(/\s+/g, " ").trim();

const TEXT_FIELDS = ["role", "model", "effort", "folder"] as const;
const skillsOf = (v: readonly string[] | undefined): string[] => [...new Set((v ?? []).map((n) => n.trim()).filter((n) => SKILL_NAME.test(n)))].slice(0, AGENT_SKILLS_MOST);

export function agentText(a: AgentProfile): string {
  const field = (name: string, value: string | undefined): string => (value ? `${name}: ${value}\n` : "");
  return `---\n${field("name", a.name)}${TEXT_FIELDS.map((f) => field(f, a[f])).join("")}${field("skills", a.skills?.join(", "))}${field("reply", a.reply && replyText(a.reply))}${a.plan ? "plan: true\n" : ""}---\n${a.soul ? `\n${a.soul}\n` : ""}`;
}

export function parseAgentFile(id: string, raw: string): AgentProfile | undefined {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw.replace(/^\uFEFF/, ""));
  if (!m) return undefined;
  const fields = new Map<string, string>();
  for (const line of m[1]!.split(/\r?\n/)) { const at = line.indexOf(":"); if (at > 0) fields.set(line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim()); }
  const name = fields.get("name"), soul = m[2]!.trim();
  if (!name) return undefined;
  const reply = replyOf(fields.get("reply")), effort = fields.get("effort"), skills = skillsOf(fields.get("skills")?.split(","));
  return {
    id, name, soul,
    ...(fields.get("role") ? { role: fields.get("role")! } : {}),
    ...(skills.length ? { skills } : {}),
    ...(fields.get("model") ? { model: fields.get("model")! } : {}),
    ...(EFFORTS.includes(effort as Effort) ? { effort: effort as Effort } : {}),
    ...(fields.get("folder") ? { folder: fields.get("folder")! } : {}),
    ...(reply ? { reply } : {}),
    ...(fields.get("plan") === "true" ? { plan: true } : {}),
  };
}

export function agentRights(who: "person" | NamedAgent, action: AgentAction, target: NamedAgent): boolean {
  if (who === "person" || action === "message" || who.id === target.id) return true;
  return who.leader === true && who.team !== undefined && who.team === target.team;
}

export function answerFor(asked: AgentMessage, rule: Reply, text: string): AgentMessage | undefined {
  if (rule === "silent") return undefined;
  if (rule === "answer") return asked.reply ? undefined : { from: asked.to, to: asked.from, text, thread: asked.thread, reply: true };
  return { from: asked.to, to: rule.forward, text, thread: asked.thread, reply: false };
}

export class AgentProfiles {
  constructor(readonly dir: string) {}

  ids(): string[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir).filter((id) => ID.test(id) && existsSync(join(this.dir, id, AGENT_FILE))).sort();
  }

  #writes = 0;

  version(): number {
    try { return Number.parseInt(readFileSync(join(this.dir, VERSION_FILE), "utf8"), 10) || 0; } catch { return 0; }
  }

  writes(): number { return this.#writes; }

  profile(id: string): AgentProfile | undefined {
    if (!ID.test(id)) return undefined;
    try { return parseAgentFile(id, readFileSync(join(this.dir, id, AGENT_FILE), "utf8")); } catch { return undefined; }
  }

  save(fields: Omit<AgentProfile, "soul"> & { soul?: string }): Saved {
    const name = oneLine(fields.name).slice(0, NAME_MOST), soul = (fields.soul ?? "").trim().slice(0, SOUL_MOST);
    if (!name) return { ok: false, error: "An agent needs a name." };
    if (!ID.test(fields.id)) return { ok: false, error: "An agent is a conversation: it needs the conversation's id." };
    const agent: AgentProfile = { id: fields.id, name, soul };
    for (const f of ["role", "model"] as const) { const v = oneLine(fields[f] ?? ""); if (v) agent[f] = v; }
    const folder = (fields.folder ?? "").replace(/[\r\n]+/g, "").trim(), skills = skillsOf(fields.skills);
    if (skills.length) agent.skills = skills;
    if (folder) agent.folder = folder;
    if (fields.effort && EFFORTS.includes(fields.effort)) agent.effort = fields.effort;
    if (fields.reply) agent.reply = fields.reply;
    if (fields.plan) agent.plan = true;
    const file = join(this.dir, agent.id, AGENT_FILE);
    this.#change(() => {
      mkdirSync(join(this.dir, agent.id), { recursive: true, mode: 0o700 });
      writeAtomically(file, agentText(agent));
    });
    return { ok: true, value: agent };
  }

  picture(id: string): AgentPicture | undefined {
    const file = join(this.dir, id, PICTURE_FILE);
    if (!ID.test(id) || !existsSync(file)) return undefined;
    const data = readFileSync(file), kind = classifyFile(data);
    return kind.kind === "image" ? { mime: kind.mime, data } : undefined;
  }

  pictureStamp(id: string): string | undefined {
    if (!ID.test(id)) return undefined;
    try { const s = statSync(join(this.dir, id, PICTURE_FILE)); return `${s.mtimeMs.toString(36)}-${s.size.toString(36)}`; } catch { return undefined; }
  }

  setPicture(id: string, data: Buffer): string | undefined {
    if (!ID.test(id)) return "An agent is a conversation: it needs the conversation's id.";
    if (data.length > AGENT_PICTURE_MOST) return PICTURE_TOO_BIG;
    if (classifyFile(data).kind !== "image") return PICTURE_KIND;
    const file = join(this.dir, id, PICTURE_FILE);
    this.#change(() => {
      mkdirSync(join(this.dir, id), { recursive: true, mode: 0o700 });
      writeAtomically(file, data);
    });
    return undefined;
  }

  clearPicture(id: string): void {
    if (!ID.test(id)) return;
    this.#change(() => rmSync(join(this.dir, id, PICTURE_FILE), { force: true }));
  }

  adopt(from: string, to: string, link: string): boolean {
    if (!ID.test(from) || !ID.test(to) || !existsSync(join(this.dir, from)) || existsSync(join(this.dir, to, AGENT_FILE))) return false;
    const source = join(this.dir, from), target = join(this.dir, to);
    this.#change(() => {
      if (existsSync(target)) this.#merge(source, from, to, link); else this.moved(source, target);
      rmSync(join(target, link), { force: true });
      if (existsSync(source) && readdirSync(source).length === 0) rmSync(source, { recursive: true, force: true });
    });
    return true;
  }

  remove(id: string): boolean {
    if (!ID.test(id) || !existsSync(join(this.dir, id))) return false;
    this.#change(() => rmSync(join(this.dir, id), { recursive: true, force: true }));
    return true;
  }

  post(id: string, ...messages: AgentMessage[]): AgentMessage[] {
    const kept = messages.map((m) => ({ ...m, key: m.key ?? randomUUID() }));
    if (!kept.length) return kept;
    const file = this.#inbox(id);
    lockedChange(file, () => writeAtomically(file, `${existsSync(file) ? readFileSync(file, "utf8") : ""}${linesOf(kept)}`));
    return kept;
  }

  inbox(id: string): AgentMessage[] {
    const file = this.#inbox(id);
    return existsSync(file) ? messagesIn(file) : [];
  }

  resumes(id: string): boolean { return this.inbox(id).some((m) => m.resumes || (m.held !== undefined && isFree(m))); }

  hold(id: string, wanted: (m: AgentMessage) => boolean = () => true): AgentMessage[] {
    const taken: AgentMessage[] = [];
    this.#rewrite(id, (all) => all.map((m) => {
      if (!isFree(m) || !wanted(m)) return m;
      const { resumes: _resumes, ...message } = m, mine = { ...message, key: m.key ?? randomUUID(), held: thisProcess() };
      taken.push(mine);
      return mine;
    }));
    return taken;
  }

  settle(id: string, changes: ReadonlyMap<string, AgentMessage | undefined>): void {
    if (changes.size) this.#rewrite(id, (all) => all.flatMap((m) => (m.key !== undefined && changes.has(m.key) ? changes.get(m.key) ?? [] : [m])));
  }

  #inbox(id: string): string { return join(this.dir, id, INBOX_FILE); }

  #rewrite(id: string, change: (all: AgentMessage[]) => AgentMessage[]): void {
    const file = this.#inbox(id);
    if (!existsSync(file)) return;
    lockedChange(file, () => {
      if (!existsSync(file)) return;
      const left = change(messagesIn(file));
      if (left.length) writeAtomically(file, linesOf(left), { durable: false }); else rmSync(file, { force: true });
    });
  }

  protected moved(from: string, to: string): void { renameSync(from, to); stateChanged(from); stateChanged(to); }

  #change<T>(write: () => T): T {
    const file = join(this.dir, VERSION_FILE);
    return lockedChange(file, () => {
      writeAtomically(file, String(this.version() + 1), { durable: false });
      this.#writes++;
      return write();
    });
  }

  #merge(source: string, from: string, to: string, link: string): void {
    const target = join(this.dir, to), inbox = join(source, INBOX_FILE), targetInbox = join(target, INBOX_FILE);
    const taken = new Set(readdirSync(target));
    const free = (name: string): string => {
      for (let n = 0; ; n++) {
        const out = n === 0 ? name : n === 1 ? `${from}-${name}` : `${from}-${n}-${name}`;
        if (!taken.has(out)) { taken.add(out); return out; }
      }
    };
    const kept = existsSync(targetInbox) ? readFileSync(targetInbox, "utf8") : undefined;
    const moves = [
      ...(existsSync(inbox) && kept === undefined ? [[inbox, targetInbox]] : []),
      ...readdirSync(source).filter((n) => n !== AGENT_FILE && n !== INBOX_FILE && n !== link).map((n) => [join(source, n), join(target, free(n))]),
      [join(source, AGENT_FILE), join(target, AGENT_FILE)],
    ] as [string, string][];
    const done: [string, string][] = [];
    try {
      if (existsSync(inbox) && kept !== undefined) this.post(to, ...messagesIn(inbox));
      for (const [a, b] of moves) { this.moved(a, b); done.push([a, b]); }
    } catch (error) {
      const undone = done.reverse().flatMap(([a, b]) => { try { this.moved(b, a); return []; } catch (failed) { return [`putting back ${b} failed: ${messageOf(failed)}`]; } });
      if (kept !== undefined) lockedChange(targetInbox, () => writeAtomically(targetInbox, kept));
      throw undone.length ? new Error([messageOf(error), ...undone].join("; "), { cause: error }) : error;
    }
    rmSync(inbox, { force: true });
    rmSync(join(source, link), { force: true });
  }
}
