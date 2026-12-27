import { AgentProfiles, TeamBook, homeFrom, projectDirs, readsNotesIn, writeAtomically } from "@navvied/engine";
import { existsSync, mkdirSync, readdirSync, type Dirent } from "node:fs";
import { join, relative, resolve } from "node:path";
import { LOCAL_MEMORY, MEMORY_FILE, PROJECT_MEMORY, projectRootOf, type MemoryPaths } from "@navvied/engine";
import { ACCOUNT_MEMORY_LOST, ACCOUNT_MEMORY_PAUSED, ACCOUNT_MEMORY_RESTART, ACCOUNT_MEMORY_RESTART_HINT, ACCOUNT_MEMORY_SHARED, ACCOUNT_MEMORY_WAITING, AGENT_ID, CLOUD_MEMORY_ASKS, CLOUD_MEMORY_LOCKED, TEAM_NAME, accountMemoryNotes, cloudAskCode, cloudSessionCode, type EngineEvent, type MemoryScope } from "@navvied/protocol";
import type { Choice } from "./io.ts";
import { AGENTS_FOLDER, TEAMS_FOLDER } from "./agent-desk.ts";

export const COMPUTER_MEMORY_FILE = "computer-memory.md";

const NOTES_OF_A_FOLDER: readonly string[] = [PROJECT_MEMORY, LOCAL_MEMORY];
const foldersUpToTheRoot = (cwd: string, home: string): string[] => projectDirs(cwd, home).slice(1).reverse().filter(readsNotesIn);
const notesIn = (dir: string): string[] => NOTES_OF_A_FOLDER.map((name) => join(dir, name)).filter((file) => existsSync(file));
const notesUpToTheRoot = (cwd: string, home: string): string[] => foldersUpToTheRoot(cwd, home).flatMap(notesIn);

export function memoryPathsFor(cwd: string, folder: string, conversation?: string, home: string = homeFrom()): MemoryPaths {
  const own = conversation !== undefined && AGENT_ID.test(conversation) ? conversation : undefined;
  const teams = new TeamBook(join(folder, TEAMS_FOLDER)), team = own ? teams.teamOf(own) : undefined, root = projectRootOf(cwd, home), between = notesUpToTheRoot(cwd, home), atHome = resolve(cwd) === resolve(home);
  return {
    ...(own ? { conversation: join(folder, AGENTS_FOLDER, own, MEMORY_FILE) } : {}),
    ...(team ? { team: teams.memoryFile(team), teamName: team } : {}),
    user: join(folder, MEMORY_FILE), computer: join(folder, COMPUTER_MEMORY_FILE),
    ...(atHome ? {} : { project: join(root, PROJECT_MEMORY), local: join(root, LOCAL_MEMORY) }),
    ...(between.length ? { folders: between } : {}),
  };
}

export interface OwnedPlace { scope: MemoryScope; paths: MemoryPaths; label?: string; key?: string }

const FOLDER_DEPTH = 8;
const FOLDERS_MOST = 10_000;
const listed = (dir: string): Dirent[] => { try { return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { return []; } };

function* folderMemories(root: string): Generator<string> {
  const queue: Array<[string, number]> = [[root, 0]];
  for (let seen = 0; seen < queue.length; seen++) {
    const [dir, depth] = queue[seen]!;
    if (dir !== root && existsSync(join(dir, PROJECT_MEMORY))) yield join(dir, PROJECT_MEMORY);
    if (depth < FOLDER_DEPTH) for (const e of listed(dir)) if (queue.length < FOLDERS_MOST && e.isDirectory() && !e.name.startsWith(".") && readsNotesIn(e.name)) queue.push([join(dir, e.name), depth + 1]);
  }
}

const conversationIds = (folder: string): string[] => listed(join(folder, AGENTS_FOLDER)).filter((e) => e.isDirectory() && AGENT_ID.test(e.name) && existsSync(join(folder, AGENTS_FOLDER, e.name, MEMORY_FILE))).map((e) => e.name);

const teamNames = (folder: string, teams: TeamBook): string[] => listed(join(folder, TEAMS_FOLDER)).filter((e) => e.isDirectory() && TEAM_NAME.test(e.name) && existsSync(teams.memoryFile(e.name))).map((e) => e.name);

export function* ownedPlaces(cwd: string, folder: string, home: string = homeFrom()): Generator<OwnedPlace> {
  const base = memoryPathsFor(cwd, folder, undefined, home), agents = new AgentProfiles(join(folder, AGENTS_FOLDER)), teams = new TeamBook(join(folder, TEAMS_FOLDER));
  for (const scope of ["user", "computer", "project", "local", "path"] as const) yield { scope, paths: base };
  const root = projectRootOf(cwd, home), named = (dir: string): string => relative(root, dir).split(/[\\/]/).join("/");
  for (const dir of foldersUpToTheRoot(cwd, home)) { const files = notesIn(dir); if (files.length) yield { scope: "folder", paths: { ...base, folders: files }, label: named(dir), key: named(dir) }; }
  for (const file of folderMemories(cwd)) yield { scope: "folder", paths: { ...base, folders: [file] }, label: named(resolve(file, "..", "..")), key: named(resolve(file, "..", "..")) };
  for (const name of teamNames(folder, teams)) yield { scope: "team", paths: { ...base, team: teams.memoryFile(name), teamName: name }, label: name, key: name };
  for (const id of conversationIds(folder)) yield { scope: "conversation", paths: { ...base, conversation: join(folder, AGENTS_FOLDER, id, MEMORY_FILE) }, label: agents.profile(id)?.name ?? id, key: id };
}

export const EXPORT_ROW: Choice = { label: "Export" };

export function writeExport(folder: string, files: readonly { name: string; text: string }[], from: { home: string; cwd: string }): string {
  const dir = resolve(from.cwd, folder.trim().replace(/^~(?=$|[\\/])/, from.home));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const f of files) writeAtomically(join(dir, f.name), f.text);
  return dir;
}

export interface AccountMemoryRow { label: string; hint?: string; cmd?: Record<string, string> }

export function accountMemoryRows(a: Extract<EngineEvent, { ev: "memory.account" }>): AccountMemoryRow[] {
  if (a.state === "waiting") return [{ label: ACCOUNT_MEMORY_WAITING }];
  if (a.state === "paused") return [{ label: ACCOUNT_MEMORY_PAUSED }];
  if (a.state === "lost") return [{ label: ACCOUNT_MEMORY_LOST }, { label: ACCOUNT_MEMORY_RESTART, hint: ACCOUNT_MEMORY_RESTART_HINT, cmd: { cmd: "memory.account.restart" } }];
  if (a.state === "locked") return [{ label: CLOUD_MEMORY_LOCKED, hint: a.code ? cloudSessionCode(a.code) : "" }];
  if (a.state === "on") return [
    { label: ACCOUNT_MEMORY_SHARED, hint: accountMemoryNotes(a.records ?? 0) },
    ...(a.cloud ?? []).map((ask) => ({ label: CLOUD_MEMORY_ASKS, hint: cloudAskCode(ask.code), cmd: { cmd: "memory.account.unlock", id: ask.id, code: ask.code } })),
  ];
  return [];
}
