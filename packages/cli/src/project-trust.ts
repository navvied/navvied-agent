import { createHash } from "node:crypto";
import { readdirSync, realpathSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { NotSaved, agentDirs, heldInstructionFiles, homeFrom, isText, listOf, lockedChange, optional, packDirs, projectDirs, projectNotesFiles, projectRootOf, readState, setAsideDamaged, shaped, writeAtomically, type SkillInfo, type TrustedAt } from "@navvied/engine";
import { personalFolder, projectTrustPath, type Env } from "./config.ts";
import { memoryPathsFor } from "./memory-ui.ts";
import { INSTRUCTION_FILE_NAMES, SKILL_FOLDERS } from "./presets.ts";

const texts = optional(listOf(isText));
const holdsAnswers = shaped({ allowed: texts, denied: texts });
const ANSWERS_KEPT = 500;
const FOLDER_KEY = "folder:";
const FOLDER_ID_LENGTH = 16;
const CASE_BLIND: ReadonlySet<NodeJS.Platform> = new Set(["darwin", "win32"]);
const NOTHING: Answers = { allowed: [], denied: [] };
export const FOLDER_ITEM = "trust:folder:";
export const TOOL_SHELL = "NAVVIED_TOOL_SHELL";
export const RUN_UNTRUSTED = "Project instructions skipped: folder not trusted. Use --trust.";
export const TRUSTED_BY_YOU_ONLY = "navvied trust runs only in your own terminal.";
export const PROGRAM_WAITS_FOR_TRUST = "This program starts only in a trusted project.";

type Answered = Pick<SkillInfo, "name" | "hash">;
interface Answers { allowed: string[]; denied: string[] }
export interface TrustPlace { home: string; personal: string; forThisRun?: string; platform?: NodeJS.Platform }

const real = (path: string): string => { try { return realpathSync(path); } catch { return resolve(path); } };
const inside = (dir: string, path: string): boolean => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);
const hasEntries = (dir: string): boolean => { try { return readdirSync(dir).length > 0; } catch { return false; } };

export class ProjectTrust {
  constructor(private readonly file: string, private readonly place: TrustPlace) {}

  #read(): Answers {
    const { allowed = [], denied = [] } = readState<{ allowed?: string[]; denied?: string[] }>(this.file, holdsAnswers) ?? {};
    return { allowed, denied };
  }

  #readable(): Answers {
    try { return this.#read(); } catch (error) {
      if (error instanceof NotSaved) return NOTHING;
      throw error;
    }
  }

  #current(): Answers {
    try { return this.#read(); } catch (error) {
      if (!(error instanceof NotSaved)) throw error;
      setAsideDamaged(this.file);
      return NOTHING;
    }
  }

  #record(key: string, allow: boolean): void {
    lockedChange(this.file, () => {
      const now = this.#current();
      const next = { allowed: now.allowed.filter((x) => x !== key), denied: now.denied.filter((x) => x !== key) };
      (allow ? next.allowed : next.denied).push(key);
      writeAtomically(this.file, JSON.stringify({ version: 1, allowed: next.allowed.slice(-ANSWERS_KEPT), denied: next.denied.slice(-ANSWERS_KEPT) }));
    });
  }

  readonly key = (s: Answered): string => `${s.name}:${s.hash}`;
  said = (s: Answered): boolean => this.#readable().allowed.includes(this.key(s));
  refused = (s: Answered): boolean => this.#readable().denied.includes(this.key(s));
  waiting(skills: readonly SkillInfo[]): SkillInfo[] { const { allowed, denied } = this.#readable(); return skills.filter((s) => s.source === "project" && !allowed.includes(this.key(s)) && !denied.includes(this.key(s))); }
  why(s: Answered): "refused" | "changed" | "waiting" { const now = this.#readable(); return now.denied.includes(this.key(s)) ? "refused" : now.allowed.some((k) => k.startsWith(`${s.name}:`)) ? "changed" : "waiting"; }
  answer(s: Answered, allow: boolean): void { this.#record(this.key(s), allow); }

  rootOf(cwd: string): string { return real(projectRootOf(real(cwd), real(this.place.home))); }
  #spelled(path: string): string { return CASE_BLIND.has(this.place.platform ?? process.platform) ? path.toLowerCase() : path; }
  #folderKey(cwd: string): string { return `${FOLDER_KEY}${this.#spelled(this.rootOf(cwd))}`; }
  folderId(cwd: string): string { return createHash("sha256").update(this.#spelled(this.rootOf(cwd))).digest("hex").slice(0, FOLDER_ID_LENGTH); }
  #personsOwn(cwd: string): boolean { return this.rootOf(cwd) === real(this.place.home) || inside(real(this.place.personal), real(cwd)); }

  folderTrusted(cwd: string): boolean {
    if (this.#personsOwn(cwd)) return true;
    if (this.place.forThisRun !== undefined && this.rootOf(this.place.forThisRun) === this.rootOf(cwd)) return true;
    return this.#readable().allowed.includes(this.#folderKey(cwd));
  }

  readonly trustedAt: TrustedAt = (dir) => this.folderTrusted(dir);

  folderRefused(cwd: string): boolean { return !this.folderTrusted(cwd) && this.#readable().denied.includes(this.#folderKey(cwd)); }

  trustFolder(cwd: string, allow: boolean): void {
    if (!this.#personsOwn(cwd)) this.#record(this.#folderKey(cwd), allow);
  }

  agentDirsOf(cwd: string): string[] {
    const root = this.rootOf(cwd);
    return agentDirs(this.place.home, this.place.personal, projectDirs(real(cwd), real(this.place.home))).slice(2).filter((dir) => inside(root, real(dir)));
  }

  itemsOf(cwd: string): string[] {
    if (this.#personsOwn(cwd)) return [];
    const { home, personal } = this.place, here = real(cwd), chain = projectDirs(here, real(home)), named = (path: string): string => relative(here, path).replace(/\\/g, "/") || ".";
    const folders = [...agentDirs(home, personal, chain).slice(2), ...chain.flatMap((d) => SKILL_FOLDERS.map((f) => join(d, ...f.split("/")))), ...packDirs(chain)].filter(hasEntries);
    const notes = projectNotesFiles(memoryPathsFor(here, personal, undefined, home));
    return [...new Set([...heldInstructionFiles(here, INSTRUCTION_FILE_NAMES, [], real(home)), ...folders.map(named), ...notes.map(named)])];
  }
}

export const ownFolder = (env: Env): string => personalFolder({ ...env, NAVVIED_CONFIG: undefined });

export const projectTrustFor = (env: Env, forThisRun?: string): ProjectTrust =>
  new ProjectTrust(projectTrustPath(env), { home: homeFrom(env), personal: ownFolder(env), ...(forThisRun !== undefined ? { forThisRun } : {}) });
