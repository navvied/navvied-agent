import { type Dirent, existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { gitEnv } from "./git-env.ts";
import { ChildEnv, execFile, spawnSync } from "./process-start.ts";
import { GIT_WORDS } from "./git-words.ts";

export interface Repository { workTree: string; gitDir: string; commonDir?: string }
export interface GitResult { ok: boolean; out: string; said: string; code: number | null }

const GIT_WAIT_MS = 60_000;
const GIT_OUTPUT_MOST = 64 * 1024 * 1024;
const NOWHERE = process.platform === "win32" ? "NUL" : "/dev/null";
const RUNS_NOTHING = ["core.fsmonitor=", `core.hooksPath=${NOWHERE}`, `core.attributesFile=${NOWHERE}`, "core.autocrlf=false", "core.safecrlf=false", "maintenance.auto=false", "gc.auto=0"];
const FILTER_KEY = /^filter\.(.+)\.(clean|smudge|process|required)$/i;
const DRIVER_KEY = /^merge\.(.+)\.driver$/i;
const CORE_WORKTREE = /^\s*\[core\][^[]*?^\s*worktree\s*=\s*(.+?)\s*$/ims;

const real = (path: string): string => realpathSync.native(path);
const lineOf = (file: string): string => readFileSync(file, "utf8").trim();
const isGitDir = (dir: string): boolean => ["HEAD", "objects", "refs"].every((name) => existsSync(join(dir, name)));

function pointedDir(root: string, marker: string): string | undefined {
  const pointed = /^gitdir:\s*(.+)$/m.exec(marker)?.[1]?.trim();
  try { return pointed ? real(resolve(real(root), pointed)) : undefined; } catch { return undefined; }
}

function linkedCheckout(root: string, gitdir: string): Repository | undefined {
  try {
    const worktrees = dirname(gitdir), common = dirname(worktrees);
    if (basename(worktrees) !== "worktrees" || !isGitDir(common) || existsSync(join(common, "commondir"))) return undefined;
    if (real(resolve(gitdir, lineOf(join(gitdir, "commondir")))) !== common) return undefined;
    if (real(dirname(resolve(gitdir, lineOf(join(gitdir, "gitdir"))))) !== real(root)) return undefined;
    return { workTree: real(root), gitDir: gitdir, commonDir: common };
  } catch { return undefined; }
}

function namedCheckout(gitdir: string): string | undefined {
  try { const named = CORE_WORKTREE.exec(readFileSync(join(gitdir, "config"), "utf8"))?.[1]; return named === undefined ? undefined : real(resolve(gitdir, named)); } catch { return undefined; }
}

function separateCheckout(root: string, gitdir: string): Repository | undefined {
  if (existsSync(join(gitdir, "commondir")) || !isGitDir(gitdir)) return undefined;
  const checkout = namedCheckout(gitdir);
  return checkout === real(root) || (checkout === undefined && basename(gitdir) !== ".git") ? { workTree: real(root), gitDir: gitdir } : undefined;
}

export function repositoryAt(root: string): Repository | undefined {
  const dot = join(root, ".git");
  try {
    const stat = lstatSync(dot);
    if (stat.isDirectory()) return existsSync(join(dot, "commondir")) ? undefined : { workTree: real(root), gitDir: real(dot) };
    if (!stat.isFile()) return undefined;
    const gitdir = pointedDir(root, readFileSync(dot, "utf8"));
    return gitdir ? linkedCheckout(root, gitdir) ?? separateCheckout(root, gitdir) : undefined;
  } catch { return undefined; }
}

export function pinRepository(cwd: string): Repository | undefined {
  for (let at = resolve(cwd); ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return repositoryAt(at);
    if (at === dirname(at)) return undefined;
  }
}

export function directlyIn(repo: Repository, dir: string): boolean {
  if (!holdsPath(repo, dir)) return false;
  for (let at = settled(dir); folded(at) !== folded(repo.workTree) && at !== dirname(at); at = dirname(at)) if (existsSync(join(at, ".git"))) return false;
  return true;
}

function settled(path: string): string {
  let rest = "", head = resolve(path);
  while (!existsSync(head) && head !== dirname(head)) { rest = join(basename(head), rest); head = dirname(head); }
  try { return join(realpathSync.native(head), rest); } catch { return resolve(path); }
}

const folded = (path: string): string => (process.platform === "linux" ? path : path.toLowerCase());

export const holdsPath = (repo: Repository, path: string): boolean => { const r = folded(settled(path)), top = folded(repo.workTree); return r === top || r.startsWith(`${top}/`) || r.startsWith(`${top}\\`); };

export const deepestHolding = (repos: readonly Repository[], path: string): Repository | undefined => repos.filter((r) => holdsPath(r, path)).sort((a, b) => b.workTree.length - a.workTree.length)[0];

const environment = (repo: Repository, more: Record<string, string> = {}): ChildEnv =>
  ChildEnv.scrubbed(gitEnv()).with({ GIT_DIR: repo.gitDir, GIT_WORK_TREE: repo.workTree, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C", ...more });

export const RUNS_NOTHING_ARGS: readonly string[] = RUNS_NOTHING.flatMap((setting) => ["-c", setting]);
const GLOBAL_CONFIGS = (): string[] => [process.env.GIT_CONFIG_GLOBAL, process.env.XDG_CONFIG_HOME ? join(process.env.XDG_CONFIG_HOME, "git", "config") : undefined, process.env.HOME ? join(process.env.HOME, ".gitconfig") : undefined, "/etc/gitconfig"].filter((p): p is string => !!p);
const stampOf = (path: string): string => { try { const s = statSync(path); return `${s.mtimeMs}:${s.ctimeMs}:${s.size}`; } catch { return "-"; } };
interface Ran { status: number | null; stdout: unknown; stderr: unknown; error?: Error }
const offFor = new Map<string, { stamp: string; off: string[] }>();
const AWAY = "";
const LISTED: ReadonlySet<number | null> = new Set([0, 1]);
const NO_CONFIG_FILE = 128;
const listedFine = (r: Ran): boolean => !r.error && typeof r.stdout === "string" && (LISTED.has(r.status) || (r.status === NO_CONFIG_FILE && r.stdout === ""));

function offSettings(listed: string): string[] {
  const off = new Set<string>();
  for (const entry of listed.split("\0")) {
    const key = entry.split("\n")[0] ?? "", filter = FILTER_KEY.exec(key)?.[1], driver = DRIVER_KEY.exec(key)?.[1];
    if (filter) for (const step of ["clean", "smudge", "process"]) off.add(`filter.${filter}.${step}=`);
    if (filter) off.add(`filter.${filter}.required=false`);
    if (driver) off.add(`merge.${driver}.driver=false`);
  }
  return [...RUNS_NOTHING_ARGS, ...[...off].flatMap((setting) => ["-c", setting])];
}

function programsOff(key: string, configs: readonly string[], list: () => Ran): readonly string[] {
  const stamp = [...configs, ...GLOBAL_CONFIGS()].map(stampOf).join("|"), kept = offFor.get(key);
  if (kept?.stamp === stamp) return kept.off;
  const listed = list();
  if (!listedFine(listed)) return RUNS_NOTHING_ARGS;
  const off = offSettings(String(listed.stdout));
  offFor.set(key, { stamp, off });
  return off;
}

const repositoryOff = (repo: Repository): readonly string[] => programsOff(repo.gitDir, [join(repo.gitDir, "config"), ...(repo.commonDir ? [join(repo.commonDir, "config")] : [])], () => spawnSync("git", [...RUNS_NOTHING_ARGS, "config", "--list", "-z"], { cwd: repo.workTree, env: environment(repo), encoding: "utf8", timeout: GIT_WAIT_MS }));
const awayOff = (): readonly string[] => programsOff(AWAY, [], () => spawnSync("git", [...RUNS_NOTHING_ARGS, "config", "--global", "--list", "-z"], { env: awayEnv(), encoding: "utf8", timeout: GIT_WAIT_MS }));

const resultOf = (r: Ran): GitResult => ({ ok: r.status === 0 && !r.error, out: typeof r.stdout === "string" ? r.stdout : "", said: String(r.stderr ?? "").trim() || (r.error?.message ?? ""), code: r.error ? null : r.status });
const laterResult = (done: (r: GitResult) => void) => (error: (Error & { code?: unknown }) | null, out: string, said: string): void => done({ ok: !error, out, said: (said || error?.message || "").trim(), code: error ? (typeof error.code === "number" ? error.code : null) : 0 });

interface GitCall { cwd?: string; env?: Record<string, string>; input?: string; timeoutMs?: number }
const awayEnv = (more: Record<string, string> = {}): ChildEnv => ChildEnv.scrubbed(gitEnv()).with({ GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", ...more });

export function gitNow(repo: Repository, args: readonly string[], o: GitCall = {}): GitResult {
  return resultOf(spawnSync("git", [...repositoryOff(repo), ...args], { cwd: o.cwd ?? repo.workTree, env: environment(repo, o.env), encoding: "utf8", timeout: GIT_WAIT_MS, maxBuffer: GIT_OUTPUT_MOST, ...(o.input !== undefined ? { input: o.input } : {}) }));
}

export function git(repo: Repository, args: readonly string[], o: GitCall = {}): Promise<GitResult> {
  return new Promise((done) => execFile("git", [...repositoryOff(repo), ...args], { cwd: o.cwd ?? repo.workTree, timeout: GIT_WAIT_MS, maxBuffer: GIT_OUTPUT_MOST, env: environment(repo, o.env) }, laterResult(done)));
}

export function cloneShared(repo: Repository, into: string): GitResult {
  return resultOf(spawnSync("git", [...repositoryOff(repo), "clone", "-q", "--shared", "--no-checkout", "--template=", "--", repo.commonDir ?? repo.gitDir, into], { cwd: repo.workTree, env: awayEnv(), encoding: "utf8", timeout: GIT_WAIT_MS }));
}

export function gitAway(args: readonly string[], o: GitCall = {}): GitResult {
  return resultOf(spawnSync("git", [...awayOff(), ...args], { ...(o.cwd ? { cwd: o.cwd } : {}), env: awayEnv(o.env), encoding: "utf8", timeout: o.timeoutMs ?? GIT_WAIT_MS, maxBuffer: GIT_OUTPUT_MOST, ...(o.input !== undefined ? { input: o.input } : {}) }));
}

export function gitAwayLater(args: readonly string[], o: GitCall = {}): Promise<GitResult> {
  return new Promise((done) => execFile("git", [...awayOff(), ...args], { ...(o.cwd ? { cwd: o.cwd } : {}), timeout: o.timeoutMs ?? GIT_WAIT_MS, maxBuffer: GIT_OUTPUT_MOST, env: awayEnv(o.env) }, laterResult(done)));
}

const NESTED_PINNED_MOST = 32;
const NESTED_SCAN_MOST = 20_000;
const NESTED_SCAN_MS = 2_000;
const SKIPPED: ReadonlySet<string> = new Set([".git", "node_modules"]);

export async function nestedRepositories(root: Repository): Promise<Repository[]> {
  const found: Repository[] = [];
  let level = [root.workTree], seen = 0;
  const until = Date.now() + NESTED_SCAN_MS;
  while (level.length) {
    const next: string[] = [];
    for (const dir of level) {
      let entries: Dirent[];
      try { entries = await readdir(dir, { withFileTypes: true }); } catch { continue; }
      if (dir !== root.workTree && entries.some((e) => e.name === ".git")) { const repo = repositoryAt(dir); if (repo) found.push(repo); }
      if (found.length >= NESTED_PINNED_MOST || seen > NESTED_SCAN_MOST || Date.now() > until) { process.emitWarning(GIT_WORDS.tooManyRepositories(NESTED_PINNED_MOST, NESTED_SCAN_MOST, NESTED_SCAN_MS / 1000)); return found.slice(0, NESTED_PINNED_MOST); }
      for (const e of entries) if (e.isDirectory() && !SKIPPED.has(e.name)) { seen++; next.push(join(dir, e.name)); }
    }
    level = next;
  }
  return found;
}
