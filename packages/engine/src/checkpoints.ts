import { lockedChange, readState, removeState, writeAtomically } from "./state-file.ts";
import { isNumber, isText, listOf, oneOf, optional, shaped } from "./state-shape.ts";
import { STATE_WORDS } from "./state-words.ts";
import { lstatSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { CheckpointInfo, RestoreEntry } from "@navvied/protocol";
import { FILE_MAX, FolderCopies, holds, isFolder, leadsOutside, textOf, type Compared, type FileChange } from "./folder-copies.ts";
import { MERGE_BYTES_MAX, takeBack } from "./line-merge.ts";
import { gitNow, type Repository } from "./repository.ts";
import { realPath } from "./tools/shell-state.ts";

export type Git = (repo: Repository, args: string[], opts?: { env?: Record<string, string>; input?: string }) => { ok: boolean; out: string };

export const spawnGit: Git = (repo, args, opts = {}) => { const r = gitNow(repo, args, opts); return { ok: r.ok, out: r.out }; };

export interface RepoSnapshot { root: string; commit: string; kept?: "copies"; large?: string[] }
export interface Checkpoint { id: string; at: number; label: string; repos: RepoSnapshot[]; after?: RepoSnapshot[]; undid?: string }
export interface Restored { changes: RestoreEntry[]; undoId: string | undefined; errors: string[]; kept: string[]; merged: string[]; large: string[] }
interface Tree { tree: string; large: string[] }
type Trees = Map<string, Tree | null>;
interface Since { at: number; cp: Checkpoint; others: ReadonlySet<string>; ours: ReadonlySet<string>; work: readonly Work[] }
interface Work { before: RepoSnapshot; after: RepoSnapshot | undefined }
interface Merged { path: string; was: string; text: string }
interface Plan { repos: { repo: RepoSnapshot; changes: FileChange[]; merged: Merged[] }[]; kept: string[]; large: string[] }

export interface CheckpointsOptions {
  dir: string;
  session: string;
  repositoryOf: (path: string) => Repository | undefined;
  git?: Git;
  now?: () => number;
  limit?: number;
  home?: string;
}

const SAFE = /^[A-Za-z0-9_-]{1,80}$/;

const isSnapshots = listOf(shaped({ root: isText, commit: isText, kept: optional(oneOf("copies")), large: optional(listOf(isText)) }));
const isCheckpointList = listOf(shaped({ id: isText, at: isNumber, label: isText, repos: isSnapshots, after: optional(isSnapshots), undid: optional(isText) }));
const placeOf = (r: RepoSnapshot): string => `${r.kept ?? ""}\0${r.root}`;
const isLarge = (path: string): boolean => { try { const s = lstatSync(path); return s.isFile() && s.size > FILE_MAX; } catch { return false; } };

function writeMerged(path: string, { was, text }: Merged): boolean {
  if (textOf(path) !== was) return false;
  try { writeAtomically(path, text, { mode: "kept", durable: false }); return true; } catch { return false; }
}

const copiesOf = (dir: string, session: string): string => join(dir, `${session}.copies`);

export function forgetCheckpoints(dir: string, session: string): void {
  if (!SAFE.test(session)) return;
  removeState(join(dir, `${session}.json`));
  rmSync(copiesOf(dir, session), { recursive: true, force: true });
}

const withRealFolder = (path: string): string => { const real = realPath(path); return real !== resolve(path) ? real : join(realPath(dirname(path)), basename(path)); };

export class Checkpoints {
  readonly #run: Git;
  readonly #o: CheckpointsOptions;
  readonly #copies: FolderCopies;

  constructor(opts: CheckpointsOptions) {
    if (!SAFE.test(opts.session)) throw new Error("invalid session id");
    this.#o = opts;
    this.#copies = new FolderCopies(copiesOf(opts.dir, opts.session), opts.home);
    this.#run = opts.git ?? spawnGit;
  }

  repoOf(path: string): string | null {
    return isAbsolute(path) ? this.#o.repositoryOf(path)?.workTree ?? null : null;
  }

  #git(root: string, args: string[], opts?: { env?: Record<string, string>; input?: string }): { ok: boolean; out: string } {
    const repo = this.#o.repositoryOf(root);
    if (!repo || repo.workTree !== root) return { ok: false, out: "" };
    try { return this.#run(repo, args, opts); } catch { return { ok: false, out: "" }; }
  }

  begin(label: string, paths: readonly string[], undid?: string): Checkpoint {
    const cp: Checkpoint = { id: `${(this.#o.now?.() ?? Date.now()).toString(36)}${Math.random().toString(36).slice(2, 6)}`, at: this.#o.now?.() ?? Date.now(), label: label.replace(/\s+/g, " ").trim().slice(0, 140), repos: [], ...(undid ? { undid } : {}) };
    for (const p of paths) this.add(cp, p);
    return cp;
  }

  add(cp: Checkpoint, path: string): boolean {
    if (!isAbsolute(path)) return false;
    const root = this.#projectOf(path);
    if (!root) return this.#addCopies(cp, isFolder(realPath(path)) ? realPath(path) : withRealFolder(path));
    if (cp.repos.some((r) => r.root === root)) return false;
    const taken = this.#snapshot(root, cp.id);
    if (!taken) return false;
    cp.repos.push(taken);
    try { this.#save(cp); } catch (error) {
      cp.repos.pop();
      if (!this.#git(root, ["update-ref", "-d", this.#ref(cp.id)]).ok) process.emitWarning(STATE_WORDS.referenceLeft(root));
      throw error;
    }
    return true;
  }

  #projectOf(path: string): string | null {
    const root = this.repoOf(path);
    return root && !holds(root, realPath(this.#o.home ?? homedir())) ? root : null;
  }

  #addCopies(cp: Checkpoint, path: string): boolean {
    const inFolder = isFolder(path), copied = cp.repos.filter((r) => r.kept);
    if (copied.some((r) => (inFolder ? r.root === path : this.#copies.has(r.commit, r.root, path)))) return false;
    const root = inFolder ? path : dirname(path), before = copied.find((r) => r.root === root);
    const commit = inFolder ? this.#copies.whole(path) : this.#copies.withFile(before?.commit, root, path);
    if (commit === undefined) return false;
    const next: RepoSnapshot = { root, commit, kept: "copies" }, repos = before ? cp.repos.map((r) => (r === before ? next : r)) : [...cp.repos, next];
    this.#save({ ...cp, repos });
    cp.repos = repos;
    return true;
  }

  list(): Checkpoint[] { return this.#load(); }

  info(): CheckpointInfo[] { return this.#load().map((c) => ({ id: c.id, at: c.at, label: c.label, repos: c.repos.map((r) => basename(r.root)) })); }

  preview(id: string): RestoreEntry[] | null {
    const trees: Trees = new Map(), since = this.#since(id, trees);
    return since ? this.#plan(since, trees).repos.flatMap(({ repo, changes, merged }) => [...changes, ...merged.map(({ path }) => ({ path, change: "revert" as const }))].map(({ path, change }) => ({ repo: basename(repo.root), path, change }))) : null;
  }

  lastChanged(everything = false): Checkpoint | undefined {
    const all = this.#load(), trees: Trees = new Map();
    let from = all.length - 1;
    for (const since of this.#backwards(all, trees)) {
      if (since.at > from) continue;
      from = since.at - 1;
      const { undid } = since.cp;
      if (undid !== undefined) { const back = all.findIndex((c) => c.id === undid); if (back < 0) return undefined; from = everything ? back : back - 1; continue; }
      const { repos, kept, large } = this.#plan(since, trees, everything);
      if (kept.length || large.length || repos.some((r) => r.changes.length || r.merged.length)) return since.cp;
    }
    return undefined;
  }

  restore(id: string, everything = false): Restored | null {
    const trees: Trees = new Map(), since = this.#since(id, trees);
    if (!since) return null;
    const { cp } = since, plan = this.#plan(since, trees, everything);
    const undo = this.begin(`Before restoring "${cp.label.slice(0, 60)}"`, cp.repos.flatMap((r) => (r.kept ? this.#copies.paths(r.commit, r.root) : [r.root])), id);
    const changes: RestoreEntry[] = [], errors: string[] = [], merged: string[] = [];
    for (const { repo, changes: wanted, merged: together } of plan.repos) {
      const failed = this.#apply(repo, wanted);
      errors.push(...failed.map((path) => `could not restore ${path}`));
      changes.push(...wanted.filter((d) => !failed.includes(repo.root) && !failed.includes(join(repo.root, d.path))).map(({ path, change }) => ({ repo: basename(repo.root), path, change })));
      for (const one of together) {
        const path = join(repo.root, one.path);
        if (writeMerged(path, one)) { merged.push(path); changes.push({ repo: basename(repo.root), path: one.path, change: "revert" }); }
        else errors.push(`could not restore ${path}`);
      }
    }
    this.settle(undo.id, true);
    return { changes, undoId: undo.repos.length ? undo.id : undefined, errors, kept: plan.kept, merged, large: plan.large };
  }

  settle(id: string, changed: boolean): void {
    const all = this.#load(), from = all.findIndex((c) => c.id === id), last = all.at(-1);
    if (from < 0 || !last) return;
    const places = new Map(all.slice(from).flatMap((c) => c.repos).map((r) => [placeOf(r), r]));
    this.#save({ ...last, after: changed ? [...places.values()].flatMap((r) => this.#again(r, last) ?? []) : [...places.values()] });
  }

  #again(repo: RepoSnapshot, of: Checkpoint): RepoSnapshot | undefined {
    if (!repo.kept) return this.#snapshot(repo.root, of.id, of.repos.find((r) => placeOf(r) === placeOf(repo))?.commit) ?? undefined;
    const commit = this.#copies.again(repo.commit, repo.root);
    return commit === undefined ? undefined : { root: repo.root, commit, kept: "copies" };
  }

  #since(id: string, trees: Trees): Since | undefined {
    for (const since of this.#backwards(this.#load(), trees)) if (since.cp.id === id) return since;
    return undefined;
  }

  *#backwards(all: readonly Checkpoint[], trees: Trees): Generator<Since> {
    const next = new Map<string, RepoSnapshot>(), others = new Set<string>(), ours = new Set<string>(), work: Work[] = [];
    const gather = (into: Set<string>, from: RepoSnapshot, to: RepoSnapshot | undefined): void => {
      const { changes, large } = this.#compare(from, to, trees);
      for (const path of [...changes.map((c) => c.path), ...large]) into.add(join(from.root, path));
    };
    for (let at = all.length - 1; at >= 0; at--) {
      const cp = all[at]!, ended = new Map((cp.after ?? []).map((r) => [placeOf(r), r]));
      for (const after of ended.values()) gather(others, after, next.get(placeOf(after)));
      for (const before of cp.repos) gather(ours, before, ended.get(placeOf(before)) ?? next.get(placeOf(before)));
      for (const before of cp.repos) { work.push({ before, after: ended.get(placeOf(before)) ?? next.get(placeOf(before)) }); next.set(placeOf(before), before); }
      yield { at, cp, others, ours, work };
    }
  }

  #plan({ cp, others, ours, work }: Since, trees: Trees, everything = false): Plan {
    const kept: string[] = [], left: string[] = [];
    const repos = cp.repos.map((repo) => {
      const { changes, large } = this.#compare(repo, undefined, trees);
      left.push(...large.map((path) => join(repo.root, path)).filter((path) => ours.has(path) && !others.has(path)));
      const merged: Merged[] = [];
      return { repo, merged, changes: changes.filter(({ path }) => {
        const full = join(repo.root, path);
        if (!others.has(full)) return true;
        if (ours.has(full) && !everything) {
          const was = leadsOutside(repo.root, path) ? undefined : textOf(full), text = was === undefined ? undefined : this.#withoutOurs(was, path, work.filter((w) => placeOf(w.before) === placeOf(repo)));
          if (was === undefined || text === undefined) kept.push(full);
          else if (text !== was) merged.push({ path, was, text });
        }
        return everything && ours.has(full);
      }) };
    });
    return { repos, kept, large: left };
  }

  #withoutOurs(current: string, path: string, work: readonly Work[]): string | undefined {
    let text = current;
    for (const { before, after } of work) {
      const did = after && this.#textIn(after, path), had = this.#textIn(before, path);
      if (did === undefined || had === undefined) return undefined;
      const without = did === had ? text : takeBack(text, did, had);
      if (without === undefined) return undefined;
      text = without;
    }
    return text;
  }

  #textIn(at: RepoSnapshot, path: string): string | undefined {
    if (at.kept) return this.#copies.text(at.commit, path);
    const file = `${at.commit}:${path}`, size = this.#git(at.root, ["cat-file", "-s", file]);
    if (!size.ok || Number(size.out) > MERGE_BYTES_MAX) return undefined;
    const blob = this.#git(at.root, ["cat-file", "blob", file]);
    return blob.ok && !/[\0\uFFFD]/.test(blob.out) ? blob.out : undefined;
  }

  #ref(id: string): string { return `refs/navvied/checkpoints/${this.#o.session}/${id}`; }

  #largeIn(root: string): string[] {
    return ["--others", "--modified"].flatMap((which) => {
      const listed = this.#git(root, ["ls-files", which, "--exclude-standard", "-z"]);
      return listed.ok ? listed.out.split("\0").filter((path) => path && isLarge(join(root, path))) : [];
    });
  }

  #tree(root: string): Tree | null {
    const index = join(tmpdir(), `navvied-index-${Math.random().toString(36).slice(2)}`);
    const env = { GIT_INDEX_FILE: index }, large = this.#largeIn(root);
    try {
      if (this.#git(root, ["rev-parse", "--verify", "-q", "HEAD"]).ok) this.#git(root, ["read-tree", "HEAD"], { env });
      const added = [".", ...large.map((path) => `:(exclude,top,literal)${path}`)].join("\0");
      if (!this.#git(root, ["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"], { env, input: `${added}\0` }).ok) return null;
      const t = this.#git(root, ["write-tree"], { env });
      return t.ok ? { tree: t.out.trim(), large } : null;
    } finally { rmSync(index, { force: true }); }
  }

  #snapshot(root: string, id: string, before?: string): RepoSnapshot | null {
    const taken = this.#tree(root);
    if (!taken) return null;
    const c = this.#git(root, ["-c", "user.name=navvied", "-c", "user.email=checkpoint@navvied.invalid", "commit-tree", taken.tree, ...(before ? ["-p", before] : []), "-m", "navvied checkpoint"]);
    const commit = c.ok ? c.out.trim() : "";
    return commit && this.#git(root, ["update-ref", this.#ref(id), commit]).ok ? { root, commit, ...(taken.large.length ? { large: taken.large } : {}) } : null;
  }

  #compare(from: RepoSnapshot, to: RepoSnapshot | undefined, trees: Trees): Compared {
    if (from.kept) return to ? { changes: this.#copies.between(from.commit, to.commit), large: [] } : this.#copies.diff(from.commit, from.root);
    if (!to && !trees.has(from.root)) trees.set(from.root, this.#tree(from.root));
    const now = to ? { tree: to.commit, large: to.large ?? [] } : trees.get(from.root);
    if (!now) return { changes: [], large: [] };
    const d = this.#git(from.root, ["diff-tree", "-r", "--name-status", "--no-renames", "-z", from.commit, now.tree]);
    if (!d.ok) return { changes: [], large: [] };
    const never = new Set(from.large), grown = now.large.filter((path) => !never.has(path));
    const wasThere = new Set(grown.filter((path) => this.#git(from.root, ["cat-file", "-e", `${from.commit}:${path}`]).ok));
    const changes: FileChange[] = [...wasThere].map((path) => ({ path, change: "revert" })), parts = d.out.split("\0").filter(Boolean);
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const status = parts[i]![0], path = parts[i + 1]!;
      if (!never.has(path) && !wasThere.has(path)) changes.push({ path, change: status === "A" ? "remove" : status === "D" ? "recreate" : "revert" });
    }
    return { changes, large: grown.filter((path) => !wasThere.has(path)) };
  }

  #apply(repo: RepoSnapshot, diff: readonly FileChange[]): string[] {
    if (repo.kept) return this.#copies.apply(repo.commit, repo.root, diff);
    const restore: string[] = [];
    for (const { path, change } of diff) {
      if (change === "remove") {
        const root = resolve(repo.root), target = resolve(root, path);
        if (target.startsWith(root + sep)) rmSync(target, { force: true });
      } else restore.push(path);
    }
    if (!restore.length) return [];
    const r = this.#git(repo.root, ["checkout", repo.commit, "--pathspec-from-file=-", "--pathspec-file-nul"], { input: `${restore.join("\0")}\0` });
    if (!r.ok) return [repo.root];
    this.#git(repo.root, ["reset", "-q"]);
    return [];
  }

  #file(): string { return join(this.#o.dir, `${this.#o.session}.json`); }

  #load(): Checkpoint[] {
    return readState<Checkpoint[]>(this.#file(), isCheckpointList) ?? [];
  }

  #save(cp: Checkpoint): void {
    lockedChange(this.#file(), () => this.#keep(cp));
  }

  #keep(cp: Checkpoint): void {
    const all = this.#load().filter((c) => c.id !== cp.id);
    all.push(cp);
    const limit = this.#o.limit ?? 40;
    const dropped = all.splice(0, Math.max(0, all.length - limit));
    writeAtomically(this.#file(), JSON.stringify(all), { durable: false });
    if (dropped.some((old) => old.repos.some((r) => r.kept))) this.#copies.keepOnly(new Set(all.flatMap((c) => [...c.repos, ...(c.after ?? [])].flatMap((r) => (r.kept ? [r.commit] : [])))));
    for (const old of dropped) for (const r of new Map([...old.repos, ...(old.after ?? [])].map((r) => [placeOf(r), r])).values()) if (!r.kept) this.#git(r.root, ["update-ref", "-d", this.#ref(old.id)]);
  }
}
