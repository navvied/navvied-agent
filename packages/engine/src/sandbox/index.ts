import { spawnSync } from "../process-start.ts";
import { accessSync, constants, existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { bubblewrapArgs, guarded, joinUserns } from "./bubblewrap.ts";
import { denialIn, type Denial } from "./denial.ts";
import { planFor, type Plan, type Rebuilt, type RebuiltEntry, type Setting } from "./policy.ts";
import { seatbeltProfile } from "./seatbelt.ts";
import { lookout } from "./lookout.ts";
import { endsWithThisProgram } from "./ends-with-us.ts";
import { UserNamespace } from "./userns.ts";
import { landing, type OwnFolders, type OwnSeed } from "../own-folders.ts";
import type { Repository } from "../repository.ts";

const OWN_FOLDER_MODE = 0o700;
const OWN_FILE_MODE = 0o600;

export class OwnFolderNotMade extends Error {}


const isLink = (path: string): boolean => { try { return lstatSync(path).isSymbolicLink(); } catch { return false; } };
const SETTINGS_AND_HOOKS = ["config", "config.worktree", "hooks"];

const gitDirsOf = (repos: readonly Repository[]): string[] => [...new Set(repos.flatMap((r) => [r.gitDir, ...(r.commonDir ? [r.commonDir] : [])]))];
const hooksOf = (repos: readonly Repository[]): string[] => [...new Set(repos.map((r) => join(r.commonDir ?? r.gitDir, "hooks")))];
const writable = (dir: string): boolean => { try { accessSync(dir, constants.W_OK); return true; } catch { return false; } };

function hooksMade(folders: readonly string[]): void {
  for (const hooks of folders) if (!existsSync(hooks) && !isLink(hooks) && writable(dirname(hooks))) try { mkdirSync(hooks, { mode: OWN_FOLDER_MODE }); } catch { continue; }
}


const EMPTY_PLACE = ".sandbox-empty";

function emptiesIn(dir: string): { file: string; dir: string } {
  const at = join(dir, EMPTY_PLACE), file = join(at, "file"), folder = join(at, "dir");
  mkdirSync(folder, { recursive: true, mode: OWN_FOLDER_MODE });
  if (!existsSync(file)) writeFileSync(file, "", { flag: "wx", mode: OWN_FILE_MODE });
  return { file, dir: folder };
}

function rebuiltBeside(seeds: readonly OwnSeed[], fixed: ReadonlySet<string>, emptyHome: string): { rebuilt: Rebuilt[]; landings: string[] } {
  const linked = seeds.filter((seed) => isLink(seed.path));
  if (!linked.length) return { rebuilt: [], landings: [] };
  const empties = emptiesIn(emptyHome), asSeed = new Map(seeds.map((seed) => [seed.path, seed]));
  const entryOf = (path: string): RebuiltEntry => {
    const seed = asSeed.get(path);
    if (isLink(path)) return seed ? { path, as: "empty", source: seed.text === undefined ? empties.dir : empties.file } : { path, as: "link", target: readlinkSync(path) };
    return { path, as: seed || fixed.has(path) ? "ro" : "rw" };
  };
  const rebuilt = [...new Set(linked.map((seed) => dirname(seed.path)))].map((dir) => ({ dir, entries: readdirSync(dir).map((name) => entryOf(join(dir, name))) }));
  return { rebuilt, landings: linked.map((seed) => landing(seed.path)) };
}

function madeBeforehand(dirs: readonly string[], seeds: readonly OwnSeed[], whose = "navvied's own folder"): void {
  const make = (path: string, text: string | undefined): void => {
    if (text === undefined) mkdirSync(path, { recursive: true, mode: OWN_FOLDER_MODE });
    else if (!existsSync(path)) { mkdirSync(dirname(path), { recursive: true, mode: OWN_FOLDER_MODE }); writeFileSync(path, text, { flag: "wx", mode: OWN_FILE_MODE }); }
  };
  for (const { path, text } of [...dirs.map((path) => ({ path, text: undefined })), ...seeds]) {
    try { make(path, text); } catch (error) {
      const said = `Not run: ${whose} ${path} could not be made (${error instanceof Error ? error.message : String(error)}), so the command could not be confined.`;
      process.emitWarning(said);
      throw new OwnFolderNotMade(said);
    }
  }
}
import { seccompProgram } from "./seccomp.ts";
import { windowsAbility, windowsLaunch, windowsLine, sandboxHelper } from "./windows.ts";

export { DEFAULT_SETTING, allowsWrite, isHidden, planFor, type Plan, type Setting } from "./policy.ts";
export { denialIn, type Denial } from "./denial.ts";
export { seatbeltProfile } from "./seatbelt.ts";
export { seccompProgram } from "./seccomp.ts";
export { bubblewrapArgs } from "./bubblewrap.ts";
export { handChild, handFds, handStdio, release, releaseFds, type Hand } from "./handshake.ts";
export { commandLine, quoteArg, useSandboxHelper, windowsLaunch, windowsLine } from "./windows.ts";
export { runConfined } from "./windows-run.ts";

export interface Ability { how: "bubblewrap" | "seatbelt" | "jobobject" | "none"; filter: boolean; why?: string }

export interface SandboxOptions {
  setting: () => Setting;
  extra?: () => string[];
  hide?: () => string[];
  protect?: () => string[];
  own?: () => OwnFolders;
  repositories?: () => readonly Repository[];
  home?: string;
  cacheHome?: string;
  tmp?: string[];
  platform?: NodeJS.Platform;
  nested?: boolean;
  helper?: string[];
  ability?: Ability;
}

export type Launch =
  | { confined: true; argv: string[]; guarded: boolean; filter?: Uint8Array; look?: { dir: string; bin: string }; line: string; plan: Plan; denial(output: string, cwd: string): Denial | undefined }
  | { confined: false; line?: string };

const BASE = ["--ro-bind", "/", "/", "--dev", "/dev", "--cap-drop", "ALL"];

function detect(platform: NodeJS.Platform): Ability {
  if (platform === "win32") return windowsAbility();
  if (platform === "darwin") {
    const r = spawnSync("sandbox-exec", ["-p", "(version 1)(allow default)", "true"], { stdio: "ignore", timeout: 10_000 });
    return r.status === 0 ? { how: "seatbelt", filter: false } : { how: "none", filter: false, why: "sandbox-exec is not available" };
  }
  if (platform !== "linux") return { how: "none", filter: false, why: "this system has no sandbox navvied can use" };
  const plain = spawnSync("bwrap", [...BASE, "true"], { encoding: "utf8", timeout: 10_000 });
  if (plain.error) return { how: "none", filter: false, why: "bwrap is not installed" };
  if (plain.status !== 0) return { how: "none", filter: false, why: /namespace|uid map|Operation not permitted|Permission denied|unshare/i.test(plain.stderr ?? "") ? "this system does not allow user namespaces" : "bwrap does not start here" };
  const program = seccompProgram();
  if (!program) return { how: "bubblewrap", filter: false };
  const filtered = spawnSync("bwrap", [...BASE, "--seccomp", "0", "true"], { input: Buffer.from(program), stdio: ["pipe", "ignore", "ignore"], timeout: 10_000 });
  return { how: "bubblewrap", filter: filtered.status === 0 };
}

const found = new Map<NodeJS.Platform, Ability>();

export function abilityOf(platform: NodeJS.Platform = process.platform): Ability {
  let a = found.get(platform);
  if (!a) { a = detect(platform); found.set(platform, a); }
  return a;
}

const heldOrStopped = (held: Promise<void>, signal?: AbortSignal): Promise<void> => !signal ? held : new Promise((done) => {
  const stop = (): void => done();
  signal.addEventListener("abort", stop, { once: true });
  void held.then(() => { signal.removeEventListener("abort", stop); done(); });
});

export class Sandbox {
  #said = false;
  #held: Promise<void> | undefined;
  readonly #space = new UserNamespace();
  constructor(private readonly o: SandboxOptions) {}

  close(): void {
    this.#space.close();
    lookout.release(this);
  }

  setting(): Setting { return this.o.setting(); }

  hold(): () => void {
    let release!: () => void;
    const held = new Promise<void>((done) => { release = done; });
    this.#held = held;
    return () => { if (this.#held === held) this.#held = undefined; release(); };
  }

  async free(signal?: AbortSignal): Promise<void> {
    while (this.#held && !signal?.aborted) await heldOrStopped(this.#held, signal);
  }

  ability(): Ability {
    if (this.o.ability) return this.o.ability;
    if (this.o.nested) return { how: "none", filter: false, why: "navvied already runs inside a sandbox" };
    return abilityOf(this.o.platform);
  }

  confine(argv: string[], at: { root: string; cwd: string; detached?: boolean }): Launch {
    if (!this.setting().on) return { confined: false };
    const ability = this.ability();
    if (ability.how === "none") {
      if (this.#said) return { confined: false };
      this.#said = true;
      return { confined: false, line: `[no sandbox: ${ability.why ?? "none here"}; commands run as they are]` };
    }
    const setting = this.setting();
    if (ability.how === "jobobject") {
      const helper = this.o.helper ?? sandboxHelper();
      if (!helper) return { confined: false, line: "[no sandbox: navvied cannot start its own helper here; commands run as they are]" };
      const detached = at.detached === true;
      return { confined: true, argv: windowsLaunch(helper, argv, { detached }), guarded: false, line: windowsLine(setting, { detached }), plan: { writable: [], readOnly: [], masked: [], anchored: [], shown: [], reopened: [], rebuilt: [], guarded: [], hiddenDirs: [], hiddenFiles: [] }, denial: () => undefined };
    }
    const own = this.o.own?.() ?? { folders: [], paths: [], seeds: [], masked: [], open: [], shown: [] };
    madeBeforehand([...own.folders, ...own.masked], own.seeds.filter((seed) => !isLink(seed.path)));
    const beside = rebuiltBeside(own.seeds, new Set(own.paths), own.masked[0] ?? tmpdir());
    const repos = this.o.repositories?.() ?? [], gitDirs = gitDirsOf(repos);
    hooksMade(hooksOf(repos));
    const plan = planFor({ root: at.root, home: this.o.home ?? homedir(), ...(this.o.cacheHome ? { cacheHome: this.o.cacheHome } : {}), tmp: this.o.tmp ?? [tmpdir(), "/tmp", "/var/tmp", "/dev/shm"], extra: [...(this.o.extra?.() ?? []), ...own.open, ...gitDirs], hide: this.o.hide?.() ?? [], protect: this.o.protect?.() ?? [], readOnly: [...own.folders, ...own.paths.filter((p) => !isLink(p)), ...gitDirs.flatMap((dir) => SETTINGS_AND_HOOKS.map((name) => join(dir, name)))], masked: own.masked, shown: own.shown, rebuilt: beside.rebuilt, guarded: beside.landings });
    const filtered = ability.how === "bubblewrap" && ability.filter;
    const guard = ability.how === "bubblewrap" && at.detached !== true;
    let started: string[];
    if (ability.how === "seatbelt") started = ["sandbox-exec", "-p", seatbeltProfile(plan, setting), ...argv];
    else {
      const space = this.#space.file();
      const bwrap = bubblewrapArgs(plan, setting, { cwd: at.cwd, filter: filtered, dieWithParent: at.detached !== true, userns: space !== undefined });
      const inside = guard ? guarded(argv) : argv;
      started = ["bwrap", ...bwrap, ...inside];
      if (space) started = joinUserns(space, started);
      if (guard) started = endsWithThisProgram(started);
    }
    const parts = ["writes only in the project, temp and caches", ...(plan.hiddenDirs.length + plan.hiddenFiles.length ? ["secret folders hidden"] : []), `network ${setting.network ? "on" : "off"}`, ...(filtered ? ["risky system calls blocked"] : [])]
    const look = ability.how === "bubblewrap" ? lookout.start(this) : undefined;
    if (ability.how === "bubblewrap" && !look) parts.push("other programs not listed");
    return { confined: true, argv: started, guarded: guard, ...(filtered ? { filter: seccompProgram()! } : {}), ...(look ? { look } : {}), line: `[sandbox: ${parts.join("; ")}]`, plan, denial: (output, cwd) => denialIn(output, plan, cwd) };
  }
}
