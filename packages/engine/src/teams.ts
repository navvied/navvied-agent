import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { TEAM_NAME, type TeamFeedLine, type TeamSaid, type TeamTaskInfo } from "@navvied/protocol";
import { lockedChange, writeAtomically } from "./state-file.ts";
import { MEMORY_FILE } from "./memory.ts";

export const TEAM_FILE = "team.json";
const TASKS_FILE = "tasks.json";
const FEED_FILE = "feed.jsonl";
const CONVERSATION_FILE = "conversation.jsonl";
export const FEED_MOST = 200;
export const FEED_KEPT = FEED_MOST;
export const CONVERSATION_KEPT = 500;
export const TASKS_KEPT = 200;
const BAD_NAME = "A team name is letters, digits, spaces, _ or -, at most 40.";
const OPEN = new Set(["pending", "in_progress"]);

export interface TeamFile { leader?: string; members: string[]; names?: Record<string, string> }
export type TeamTask = Omit<TeamTaskInfo, "ready">;
export type NewTask = Pick<TeamTask, "subject"> & Partial<Pick<TeamTask, "body" | "owner" | "blockedBy">>;

export const isReady = (task: TeamTask, all: readonly TeamTask[]): boolean =>
  task.status === "pending" && task.blockedBy.every((id) => !OPEN.has(all.find((t) => t.id === id)?.status ?? "completed"));

const tidy = ({ leader, members, names }: TeamFile): TeamFile => {
  const kept = Object.entries(names ?? {}).filter(([id]) => members.includes(id));
  return { ...(leader ? { leader } : {}), members, ...(kept.length ? { names: Object.fromEntries(kept) } : {}) };
};
const newId = (): string => randomBytes(4).toString("hex");
const bounded = (all: TeamTask[]): TeamTask[] => {
  let over = all.length - TASKS_KEPT;
  if (over <= 0) return all;
  const newest = all.at(-1);
  return all.filter((t) => OPEN.has(t.status) || t === newest || over-- <= 0);
};
const linesIn = <T>(file: string, most: number): T[] => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).slice(-most).flatMap((l) => { try { return [JSON.parse(l) as T]; } catch { return []; } }) : []);
const appended = (file: string, line: unknown, kept: number): void => {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  lockedChange(file, () => {
    const earlier = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).slice(1 - kept) : [];
    writeAtomically(file, `${[...earlier, JSON.stringify(line)].join("\n")}\n`, { durable: false });
  });
};
const readJson = <T>(file: string, empty: T): T => { try { return JSON.parse(readFileSync(file, "utf8")) as T; } catch { return empty; } };

export class TeamBook {
  constructor(readonly dir: string) {}

  names(): string[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir).filter((n) => TEAM_NAME.test(n) && (this.of(n)?.members.length ?? 0) > 0).sort();
  }

  of(name: string): TeamFile | undefined {
    if (!TEAM_NAME.test(name)) return undefined;
    const file = join(this.dir, name, TEAM_FILE);
    return existsSync(file) ? readJson<TeamFile>(file, { members: [] }) : undefined;
  }

  teamOf(id: string): string | undefined { return this.names().find((n) => this.of(n)!.members.includes(id)); }

  join(name: string, id: string, leader: boolean, label?: string): string | undefined {
    if (!TEAM_NAME.test(name)) return BAD_NAME;
    const had = this.teamOf(id);
    if (had && had !== name) this.leave(id);
    this.#change(name, (t) => {
      const members = t.members.includes(id) ? t.members : [...t.members, id];
      const head = leader ? id : t.leader === id ? undefined : t.leader;
      return { ...(head ? { leader: head } : {}), members, names: { ...t.names, ...(label ? { [id]: label } : {}) } };
    });
    return undefined;
  }

  leave(id: string): void {
    const name = this.teamOf(id);
    if (name) this.#change(name, (t) => ({ ...t, ...(t.leader === id ? { leader: undefined } : {}), members: t.members.filter((m) => m !== id) }));
  }

  replaceMember(id: string, to: string, label: string): void {
    const name = this.teamOf(id);
    if (!name) return;
    const swap = (m: string): string => (m === id ? to : m);
    this.#change(name, (t) => ({ ...(t.leader ? { leader: swap(t.leader) } : {}), members: [...new Set(t.members.map(swap))], names: { ...t.names, [to]: label } }));
    this.#tasks(name, (all) => (all.some((t) => t.owner === id) ? [all.map((t) => (t.owner === id ? { ...t, owner: to } : t)), undefined] : [all, undefined]));
  }

  label(id: string, label: string): void {
    const name = this.teamOf(id);
    if (name && this.of(name)!.names?.[id] !== label) this.#change(name, (t) => ({ ...t, names: { ...t.names, [id]: label } }));
  }

  tasks(name: string): TeamTask[] { return TEAM_NAME.test(name) ? readJson<TeamTask[]>(join(this.dir, name, TASKS_FILE), []) : []; }

  addTask(name: string, fields: NewTask): TeamTask {
    return this.#tasks(name, (all) => {
      const task: TeamTask = { id: newId(), number: all.reduce((n, t) => Math.max(n, t.number), 0) + 1, subject: fields.subject, ...(fields.body ? { body: fields.body } : {}), ...(fields.owner ? { owner: fields.owner } : {}), status: "pending", blockedBy: fields.blockedBy ?? [] };
      return [[...all, task], task];
    });
  }

  changeTask(name: string, number: number, change: (task: TeamTask, all: readonly TeamTask[]) => TeamTask | string): TeamTask | string {
    return this.#tasks<TeamTask | string>(name, (all) => {
      const task = all.find((t) => t.number === number);
      if (!task) return [all, `There is no task ${number} in the ${name} team.`];
      const next = change(task, all);
      return typeof next === "string" ? [all, next] : [all.map((t) => (t.id === task.id ? next : t)), next];
    });
  }

  record(name: string | undefined, line: TeamFeedLine): void {
    const file = this.#feedFile(name);
    if (file) appended(file, line, FEED_KEPT);
  }

  feed(name: string | undefined, most = FEED_MOST): TeamFeedLine[] {
    const file = this.#feedFile(name);
    return file ? linesIn<TeamFeedLine>(file, most) : [];
  }

  say(name: string, line: TeamSaid): void { if (TEAM_NAME.test(name)) appended(join(this.dir, name, CONVERSATION_FILE), line, CONVERSATION_KEPT); }

  conversation(name: string, most = CONVERSATION_KEPT): TeamSaid[] { return TEAM_NAME.test(name) ? linesIn<TeamSaid>(join(this.dir, name, CONVERSATION_FILE), most) : []; }

  memoryFile(name: string): string { return join(this.dir, name, MEMORY_FILE); }

  #feedFile(name: string | undefined): string | undefined {
    if (name === undefined) return join(this.dir, FEED_FILE);
    return TEAM_NAME.test(name) ? join(this.dir, name, FEED_FILE) : undefined;
  }

  #change(name: string, change: (t: TeamFile) => TeamFile): void {
    const file = join(this.dir, name, TEAM_FILE);
    mkdirSync(join(this.dir, name), { recursive: true, mode: 0o700 });
    lockedChange(file, () => writeAtomically(file, JSON.stringify(tidy(change(this.of(name) ?? { members: [] })))));
  }

  #tasks<T>(name: string, change: (all: TeamTask[]) => [TeamTask[], T]): T {
    const file = join(this.dir, name, TASKS_FILE);
    return lockedChange(file, () => {
      const before = this.tasks(name);
      const [after, out] = change(before);
      if (after !== before) writeAtomically(file, JSON.stringify(bounded(after)));
      return out;
    });
  }
}
