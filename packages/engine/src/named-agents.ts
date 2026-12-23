import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { lockedChange, writeAtomically } from "./state-file.ts";

export const MOST_HOPS = 6;
export const AGENT_FILE = "AGENT.md";
const INBOX_FILE = "inbox.jsonl";
const SESSION_FILE = "session";
const NAME_MOST = 40;
const SOUL_MOST = 12_000;
const ID = /^[a-z0-9]{8}$/;

export type Reply = "answer" | "silent" | { forward: string };
export type AgentAction = "wake" | "stop" | "assign" | "message";

export interface NamedAgent {
  id: string;
  name: string;
  soul: string;
  team?: string;
  leader?: boolean;
  model?: string;
  folder?: string;
  reply?: Reply;
}

export interface Team { name: string; leader?: string; members: string[] }
export interface AgentMessage { from: string; to: string; text: string; thread: string; hop: number; reply: boolean; team?: string; task?: true }
export type Saved = { ok: true; value: NamedAgent } | { ok: false; error: string };
export type AgentFields = Omit<NamedAgent, "id"> & { id?: string };

const replyText = (r: Reply): string => (typeof r === "string" ? r : `forward:${r.forward}`);
const replyOf = (text: string | undefined): Reply | undefined => {
  if (text === "answer" || text === "silent") return text;
  const to = /^forward:(.+)$/.exec(text ?? "")?.[1]?.trim();
  return to ? { forward: to } : undefined;
};
const oneLine = (t: string): string => t.replace(/\s+/g, " ").trim();
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export function agentText(a: NamedAgent): string {
  const field = (name: string, value: string | undefined): string => (value ? `${name}: ${value}\n` : "");
  return `---\n${field("name", a.name)}${field("team", a.team)}${a.leader ? "leader: true\n" : ""}${field("model", a.model)}${field("folder", a.folder)}${field("reply", a.reply && replyText(a.reply))}---\n\n${a.soul}\n`;
}

export function parseAgentFile(id: string, raw: string): NamedAgent | undefined {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw.replace(/^\uFEFF/, ""));
  if (!m) return undefined;
  const fields = new Map<string, string>();
  for (const line of m[1]!.split(/\r?\n/)) { const at = line.indexOf(":"); if (at > 0) fields.set(line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim()); }
  const name = fields.get("name"), soul = m[2]!.trim();
  if (!name || !soul) return undefined;
  const reply = replyOf(fields.get("reply"));
  return {
    id, name, soul,
    ...(fields.get("team") ? { team: fields.get("team")! } : {}),
    ...(fields.get("leader") === "true" ? { leader: true } : {}),
    ...(fields.get("model") ? { model: fields.get("model")! } : {}),
    ...(fields.get("folder") ? { folder: fields.get("folder")! } : {}),
    ...(reply ? { reply } : {}),
  };
}

export function agentRights(who: "person" | NamedAgent, action: AgentAction, target: NamedAgent): boolean {
  if (who === "person" || action === "message" || who.id === target.id) return true;
  return who.leader === true && who.team !== undefined && who.team === target.team;
}

export function answerFor(asked: AgentMessage, rule: Reply, text: string): AgentMessage | undefined {
  if (asked.hop >= MOST_HOPS || rule === "silent") return undefined;
  if (rule === "answer") return asked.reply ? undefined : { from: asked.to, to: asked.from, text, thread: asked.thread, hop: asked.hop + 1, reply: true };
  return { from: asked.to, to: rule.forward, text, thread: asked.thread, hop: asked.hop + 1, reply: false };
}

export class AgentBook {
  constructor(readonly dir: string) {}

  list(): NamedAgent[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir).filter((id) => ID.test(id)).flatMap((id) => {
      try { return parseAgentFile(id, readFileSync(join(this.dir, id, AGENT_FILE), "utf8")) ?? []; } catch { return []; }
    }).sort((a, b) => a.name.localeCompare(b.name));
  }

  find(nameOrId: string): NamedAgent | undefined { return this.list().find((a) => a.id === nameOrId || same(a.name, nameOrId)); }

  save(fields: AgentFields): Saved {
    const name = oneLine(fields.name).slice(0, NAME_MOST), soul = fields.soul.trim().slice(0, SOUL_MOST);
    if (!name) return { ok: false, error: "An agent needs a name." };
    if (!soul) return { ok: false, error: `${name} needs a soul: who it is and how it works, in a few sentences.` };
    const all = this.list();
    const twin = all.find((a) => a.id !== fields.id && same(a.name, name));
    if (twin) return { ok: false, error: `There is already an agent called ${twin.name}.` };
    const id = fields.id && ID.test(fields.id) ? fields.id : this.#newId(all);
    const team = fields.team ? oneLine(fields.team) : undefined;
    const agent: NamedAgent = { id, name, soul, ...(team ? { team } : {}), ...(fields.leader && team ? { leader: true } : {}), ...(fields.model ? { model: oneLine(fields.model) } : {}), ...(fields.folder ? { folder: fields.folder.trim() } : {}), ...(fields.reply ? { reply: fields.reply } : {}) };
    const file = join(this.dir, id, AGENT_FILE);
    mkdirSync(join(this.dir, id), { recursive: true, mode: 0o700 });
    lockedChange(file, () => writeAtomically(file, agentText(agent)));
    return { ok: true, value: agent };
  }

  remove(id: string): boolean {
    if (!ID.test(id) || !existsSync(join(this.dir, id))) return false;
    rmSync(join(this.dir, id), { recursive: true, force: true });
    return true;
  }

  teams(): Team[] {
    const byName = new Map<string, Team>();
    for (const a of this.list()) {
      if (!a.team) continue;
      const t = byName.get(a.team) ?? { name: a.team, members: [] };
      t.members.push(a.name);
      if (a.leader && !t.leader) t.leader = a.name;
      byName.set(a.team, t);
    }
    return [...byName.values()].map((t) => ({ name: t.name, ...(t.leader ? { leader: t.leader } : {}), members: t.members.sort() })).sort((a, b) => a.name.localeCompare(b.name));
  }

  sessionOf(id: string): string {
    const file = join(this.dir, id, SESSION_FILE);
    return lockedChange(file, () => {
      const had = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
      if (had) return had;
      const made = randomUUID();
      writeAtomically(file, `${made}\n`);
      return made;
    });
  }

  post(id: string, message: AgentMessage): void {
    const file = join(this.dir, id, INBOX_FILE);
    lockedChange(file, () => writeAtomically(file, `${existsSync(file) ? readFileSync(file, "utf8") : ""}${JSON.stringify(message)}\n`));
  }

  take(id: string): AgentMessage[] {
    const file = join(this.dir, id, INBOX_FILE);
    if (!existsSync(file)) return [];
    return lockedChange(file, () => {
      const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
      rmSync(file, { force: true });
      return lines.flatMap((l) => { try { return [JSON.parse(l) as AgentMessage]; } catch { return []; } });
    });
  }

  #newId(all: readonly NamedAgent[]): string {
    for (;;) { const id = randomBytes(6).toString("base64url").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8); if (id.length === 8 && !all.some((a) => a.id === id)) return id; }
  }
}
