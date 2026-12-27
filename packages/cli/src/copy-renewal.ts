import { cloneShared, repositoryAt, systemLocks, writeAtomically, type FolderLock, type Repository } from "@navvied/engine";
import { closeSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, renameSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { COPY_WORDS } from "./copy-words.ts";
import { GIT_FOLDER, asWho, carryExcludes, commonOf, git, midOperation, projectWays, real } from "./copy-git.ts";

export const RENEWING = ".renewing";
export const ASIDE = ".aside";
export const BASE_REFS = "refs/navvied/base/";
const POINTER = /^gitdir: (.+)$/m;
const MODULES = "modules";
const MOVED_RECORD = "navvied-moved.json";
const GITLINK = "160000";
const EXECUTABLE = 0o111;
const HASH_CHUNK = 64 * 1024;
const LOOK_AGAIN_MS = 100;
export const RENEWAL_WAIT_MS = 120_000;

export interface OldCopy { conversation: string; root: string; top: Repository; branch: string }
export type Renewed = { state: "renewed" } | { state: "held" } | { state: "busy"; said: string } | { state: "none" };
export interface Moves { rename(from: string, to: string): void }
const SYSTEM_MOVES: Moves = { rename: (from, to) => renameSync(from, to) };

class NotRenewed extends Error {}

export const isWorktreeCopy = (root: string): boolean => { try { return lstatSync(join(root, GIT_FOLDER)).isFile(); } catch { return false; } };
const insideOf = (parent: string, path: string): boolean => { const r = relative(parent, path); return r !== "" && !r.startsWith("..") && !isAbsolute(r); };
const pointed = (dir: string): string | undefined => { try { const named = POINTER.exec(readFileSync(join(dir, GIT_FOLDER), "utf8"))?.[1]?.trim(); return named ? real(isAbsolute(named) ? named : join(real(dir), named)) : undefined; } catch { return undefined; } };
const exists = (path: string): boolean => { try { lstatSync(path); return true; } catch { return false; } };
const lockName = (top: Repository): string => `navvied-copy-renewal:${real(commonOf(top))}`;
const takeLock = (top: Repository): FolderLock | undefined => systemLocks(real(commonOf(top)), lockName(top), 0);

export function worktreeAdmin(root: string, top: Repository): string | undefined {
  const admin = pointed(root);
  return admin && insideOf(real(join(commonOf(top), "worktrees")), admin) ? admin : undefined;
}

const must = async (repo: Repository, args: readonly string[]): Promise<string> => {
  const done = await git(repo, args);
  if (!done.ok) throw new NotRenewed(`git ${args.find((a) => !a.startsWith("-") && !a.includes("=")) ?? ""} said ${done.out.split("\n").at(-1) ?? ""}`);
  return done.out;
};

const listed = async (repo: Repository, args: readonly string[]): Promise<string[]> => (await must(repo, ["ls-files", "-z", ...args])).split("\0").filter(Boolean);

function* entriesOf(root: string, at: string): Generator<string> {
  yield at;
  if (!lstatSync(join(root, at)).isDirectory()) return;
  for (const name of readdirSync(join(root, at))) yield* entriesOf(root, join(at, name));
}

function hashOf(path: string): string {
  const hash = createHash("sha256"), chunk = Buffer.alloc(HASH_CHUNK), fd = openSync(path, "r");
  try { for (let got = readSync(fd, chunk); got > 0; got = readSync(fd, chunk)) hash.update(chunk.subarray(0, got)); } finally { closeSync(fd); }
  return hash.digest("hex");
}

const sameEntry = (a: string, b: string): boolean => {
  const x = lstatSync(a), y = lstatSync(b);
  if (x.isSymbolicLink() || y.isSymbolicLink()) return x.isSymbolicLink() && y.isSymbolicLink() && readlinkSync(a) === readlinkSync(b);
  if (x.isDirectory() || y.isDirectory()) return x.isDirectory() && y.isDirectory();
  return x.isFile() && y.isFile() && x.size === y.size && (x.mode & EXECUTABLE) === (y.mode & EXECUTABLE) && hashOf(a) === hashOf(b);
};

interface Kept { files: string[]; whole: string[]; ignored: string[] }

async function keptOf(worktree: Repository): Promise<Kept> {
  const staged = (await listed(worktree, ["--stage"])).map((line) => { const tab = line.indexOf("\t"); return { mode: line.slice(0, 6), path: line.slice(tab + 1) }; });
  const others = await listed(worktree, ["--others", "--exclude-standard"]);
  const whole = [...new Set([...staged.filter((e) => e.mode === GITLINK).map((e) => e.path), ...others.filter((p) => p.endsWith("/")).map((p) => p.slice(0, -1))])];
  const files = [...new Set([...staged.filter((e) => e.mode !== GITLINK).map((e) => e.path), ...others.filter((p) => !p.endsWith("/"))])];
  const ignored = (await listed(worktree, ["--others", "--ignored", "--exclude-standard", "--directory"])).map((p) => p.replace(/\/$/, ""));
  return { files: files.filter((p) => exists(join(worktree.workTree, p))), whole: whole.filter((p) => exists(join(worktree.workTree, p))), ignored };
}

function copied(root: string, fresh: string, kept: Kept): void {
  for (const path of [...kept.files, ...kept.whole]) {
    mkdirSync(dirname(join(fresh, path)), { recursive: true });
    cpSync(join(root, path), join(fresh, path), { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, errorOnExist: true, force: false });
  }
}

function verified(root: string, fresh: string, kept: Kept, rewritten: ReadonlySet<string>): void {
  for (const path of [...kept.files, ...kept.whole.flatMap((dir) => [...entriesOf(root, dir)])]) {
    if (rewritten.has(path)) continue;
    if (!exists(join(fresh, path)) || !sameEntry(join(root, path), join(fresh, path))) throw new NotRenewed(`${path} is not the same in the renewed copy`);
  }
}

async function modulesMoved(root: string, fresh: string, admin: string, made: Repository, kept: Kept): Promise<Set<string>> {
  const rewritten = new Set<string>();
  if (!existsSync(join(admin, MODULES))) return rewritten;
  cpSync(join(admin, MODULES), join(made.gitDir, MODULES), { recursive: true, verbatimSymlinks: true });
  const oldAdmin = real(admin), freshRoot = real(fresh);
  for (const path of kept.whole.flatMap((dir) => [...entriesOf(fresh, dir)])) {
    if (basename(path) !== GIT_FOLDER || !lstatSync(join(fresh, path)).isFile()) continue;
    const at = dirname(path), module = pointed(join(root, at));
    if (!module || !insideOf(join(oldAdmin, MODULES), module)) continue;
    const moved = join(made.gitDir, relative(oldAdmin, module));
    writeAtomically(join(fresh, path), `gitdir: ${relative(join(freshRoot, at), moved)}\n`);
    await must(made, ["config", "--file", join(moved, "config"), "core.worktree", relative(moved, join(freshRoot, at))]);
    rewritten.add(path);
  }
  return rewritten;
}

async function built(old: OldCopy, admin: string, fresh: string): Promise<Kept> {
  const worktree = repositoryAt(old.root);
  if (!worktree) throw new NotRenewed(COPY_WORDS.notOurs);
  const own = `refs/heads/${old.branch}`, head = await must(worktree, ["rev-parse", "--verify", "HEAD^{commit}"]), staged = await must(worktree, ["write-tree"]);
  const kept = await keptOf(worktree);
  const cloned = cloneShared(old.top, fresh), made = cloned.ok ? repositoryAt(fresh) : undefined;
  if (!made) throw new NotRenewed(cloned.said.split("\n").at(-1) ?? "");
  carryExcludes(old.top, made.gitDir);
  await must(made, ["update-ref", own, head]);
  await must(made, ["symbolic-ref", "HEAD", own]);
  let tip = head;
  const step = async (tree: string, message: string): Promise<void> => {
    if (tree === (await must(made, ["rev-parse", `${tip}^{tree}`]))) return;
    const next = await must(made, [...(await asWho(made)), "commit-tree", tree, "-p", tip, "-m", message]);
    await must(made, ["update-ref", own, next, tip]);
    tip = next;
  };
  await step(staged, COPY_WORDS.stagedMessage);
  await must(made, ["read-tree", tip]);
  copied(old.root, fresh, kept);
  const rewritten = await modulesMoved(old.root, fresh, admin, made, kept);
  const ways = await projectWays(old.top);
  await must(made, [...ways, "add", "-A"]);
  await step(await must(made, ["write-tree"]), COPY_WORDS.renewedMessage);
  verified(old.root, fresh, kept, rewritten);
  await must(old.top, ["update-ref", `${BASE_REFS}${old.conversation}`, head]);
  return kept;
}

function moveAll(paths: readonly string[], from: string, to: string, moves: Moves): void {
  const done: string[] = [];
  try {
    for (const path of paths) {
      if (!exists(join(from, path)) || exists(join(to, path))) continue;
      mkdirSync(dirname(join(to, path)), { recursive: true });
      moves.rename(join(from, path), join(to, path));
      done.push(path);
    }
  } catch (error) {
    for (const path of done.reverse()) renameSync(join(to, path), join(from, path));
    throw error;
  }
}

function swapped(root: string, fresh: string, ignored: readonly string[], moves: Moves): void {
  const record = join(fresh, GIT_FOLDER, MOVED_RECORD), aside = `${root}${ASIDE}`;
  writeAtomically(record, JSON.stringify(ignored));
  moveAll(ignored, root, fresh, moves);
  try { moves.rename(root, aside); } catch (error) { moveAll(ignored, fresh, root, SYSTEM_MOVES); throw error; }
  try {
    moves.rename(fresh, root);
  } catch (error) {
    renameSync(aside, root);
    moveAll(ignored, fresh, root, SYSTEM_MOVES);
    throw error;
  }
  rmSync(join(root, GIT_FOLDER, MOVED_RECORD), { force: true });
}

async function finishedAside(old: OldCopy): Promise<void> {
  const aside = `${old.root}${ASIDE}`, now = repositoryAt(old.root);
  if (!existsSync(aside) || !now || now.commonDir || !(await git(now, ["rev-parse", "--verify", `refs/heads/${old.branch}^{commit}`])).ok) return;
  const base = await git(old.top, ["rev-parse", "--verify", `${BASE_REFS}${old.conversation}`]);
  await forgetWorktree(old, aside, base.ok ? base.out : undefined);
}

export async function forgetWorktree(old: OldCopy, at: string, expected: string | undefined): Promise<void> {
  const admin = worktreeAdmin(at, old.top), own = `refs/heads/${old.branch}`;
  rmSync(at, { recursive: true, force: true });
  if (admin) rmSync(admin, { recursive: true, force: true });
  await git(old.top, ["worktree", "prune"]);
  if (expected) await git(old.top, ["update-ref", "--no-deref", "-d", own, expected]);
}

const movedRecord = (fresh: string): string[] => { try { const kept: unknown = JSON.parse(readFileSync(join(fresh, GIT_FOLDER, MOVED_RECORD), "utf8")); return Array.isArray(kept) ? kept.filter((p): p is string => typeof p === "string") : []; } catch { return []; } };

function settled(root: string): void {
  const fresh = `${root}${RENEWING}`, aside = `${root}${ASIDE}`;
  if (!existsSync(fresh)) return;
  if (!existsSync(root) && existsSync(aside)) { renameSync(fresh, root); rmSync(join(root, GIT_FOLDER, MOVED_RECORD), { force: true }); return; }
  moveAll(movedRecord(fresh), fresh, root, SYSTEM_MOVES);
  rmSync(fresh, { recursive: true, force: true });
}

export async function renewalDone(top: Repository, waitMs = RENEWAL_WAIT_MS): Promise<boolean> {
  for (const until = Date.now() + waitMs; ;) {
    const lock = takeLock(top);
    if (lock) { lock.release(); return true; }
    if (Date.now() >= until) return false;
    await new Promise((done) => setTimeout(done, LOOK_AGAIN_MS));
  }
}

export async function renew(old: OldCopy, moves: Moves = SYSTEM_MOVES): Promise<Renewed> {
  const lock = takeLock(old.top);
  if (!lock) return { state: "held" };
  try {
    settled(old.root);
    if (!isWorktreeCopy(old.root)) { await finishedAside(old); return { state: "none" }; }
    const admin = worktreeAdmin(old.root, old.top);
    if (!admin) throw new NotRenewed(COPY_WORDS.notOurs);
    if (midOperation(admin)) return { state: "busy", said: COPY_WORDS.midOperation(old.root) };
    const fresh = `${old.root}${RENEWING}`;
    try {
      const kept = await built(old, admin, fresh);
      swapped(old.root, fresh, kept.ignored, moves);
      return { state: "renewed" };
    } finally {
      if (isWorktreeCopy(old.root)) rmSync(fresh, { recursive: true, force: true });
    }
  } catch (error) {
    throw error instanceof NotRenewed ? new Error(`the copy ${old.root} was not renewed: ${error.message}`) : error;
  } finally {
    lock.release();
  }
}
