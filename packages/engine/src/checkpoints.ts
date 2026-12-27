import { lockedChange, readState, removeState, writeAtomically } from "./state-file.ts";
import { isNumber, isText, listOf, shaped } from "./state-shape.ts";
import { STATE_WORDS } from "./state-words.ts";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, resolve, sep } from "node:path";
import type { CheckpointInfo, RestoreEntry } from "@navvied/protocol";
import { gitNow, type Repository } from "./repository.ts";

export type Git = (repo: Repository, args: string[], opts?: { env?: Record<string, string>; input?: string }) => { ok: boolean; out: string };

export const spawnGit: Git = (repo, args, opts = {}) => { const r = gitNow(repo, args, opts); return { ok: r.ok, out: r.out }; };

export interface RepoSnapshot { root: string; commit: string }
export interface Checkpoint { id: string; at: number; label: string; repos: RepoSnapshot[] }

export interface CheckpointsOptions {
  dir: string;
  session: string;
  repositoryOf: (path: string) => Repository | undefined;
  git?: Git;
  now?: () => number;
  limit?: number;
}

const SAFE = /^[A-Za-z0-9_-]{1,80}$/;

const isCheckpointList = listOf(shaped({ id: isText, at: isNumber, label: isText, repos: listOf(shaped({ root: isText, commit: isText })) }));

export function forgetCheckpoints(dir: string, session: string): void {
  if (SAFE.test(session)) removeState(join(dir, `${session}.json`));
}

export class Checkpoints {
  readonly #run: Git;
  readonly #o: CheckpointsOptions;

  constructor(opts: CheckpointsOptions) {
    if (!SAFE.test(opts.session)) throw new Error("invalid session id");
    this.#o = opts;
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

  begin(label: string, paths: readonly string[]): Checkpoint {
    const cp: Checkpoint = { id: `${(this.#o.now?.() ?? Date.now()).toString(36)}${Math.random().toString(36).slice(2, 6)}`, at: this.#o.now?.() ?? Date.now(), label: label.replace(/\s+/g, " ").trim().slice(0, 140), repos: [] };
    for (const p of paths) this.add(cp, p);
    return cp;
  }

  add(cp: Checkpoint, path: string): boolean {
    const root = this.repoOf(path);
    if (!root || cp.repos.some((r) => r.root === root)) return false;
    const commit = this.#snapshot(root, cp.id);
    if (!commit) return false;
    cp.repos.push({ root, commit });
    try { this.#save(cp); } catch (error) {
      cp.repos.pop();
      if (!this.#git(root, ["update-ref", "-d", this.#ref(cp.id)]).ok) process.emitWarning(STATE_WORDS.referenceLeft(root));
      throw error;
    }
    return true;
  }

  list(): Checkpoint[] { return this.#load(); }

  info(): CheckpointInfo[] { return this.#load().map((c) => ({ id: c.id, at: c.at, label: c.label, repos: c.repos.map((r) => basename(r.root)) })); }

  preview(id: string): RestoreEntry[] | null {
    const cp = this.#load().find((c) => c.id === id);
    return cp ? cp.repos.flatMap((r) => this.#diff(r).map(({ path, change }) => ({ repo: basename(r.root), path, change }))) : null;
  }

  restore(id: string): { changes: RestoreEntry[]; undoId: string | undefined; errors: string[] } | null {
    const cp = this.#load().find((c) => c.id === id);
    if (!cp) return null;
    const undo = this.begin(`Before restoring "${cp.label.slice(0, 60)}"`, cp.repos.map((r) => r.root));
    const changes: RestoreEntry[] = [], errors: string[] = [];
    for (const repo of cp.repos) {
      const diff = this.#diff(repo);
      const failure = this.#apply(repo, diff);
      if (failure) errors.push(failure);
      else changes.push(...diff.map(({ path, change }) => ({ repo: basename(repo.root), path, change })));
    }
    return { changes, undoId: undo.repos.length ? undo.id : undefined, errors };
  }

  #ref(id: string): string { return `refs/navvied/checkpoints/${this.#o.session}/${id}`; }

  #tree(root: string): string | null {
    const index = join(tmpdir(), `navvied-index-${Math.random().toString(36).slice(2)}`);
    const env = { GIT_INDEX_FILE: index };
    try {
      if (this.#git(root, ["rev-parse", "--verify", "-q", "HEAD"]).ok) this.#git(root, ["read-tree", "HEAD"], { env });
      if (!this.#git(root, ["add", "-A", "--", "."], { env }).ok) return null;
      const t = this.#git(root, ["write-tree"], { env });
      return t.ok ? t.out.trim() : null;
    } finally { rmSync(index, { force: true }); }
  }

  #snapshot(root: string, id: string): string | null {
    const tree = this.#tree(root);
    if (!tree) return null;
    const c = this.#git(root, ["-c", "user.name=navvied", "-c", "user.email=checkpoint@navvied.invalid", "commit-tree", tree, "-m", "navvied checkpoint"]);
    const commit = c.ok ? c.out.trim() : "";
    return commit && this.#git(root, ["update-ref", this.#ref(id), commit]).ok ? commit : null;
  }

  #diff(repo: RepoSnapshot): { path: string; change: RestoreEntry["change"] }[] {
    const now = this.#tree(repo.root);
    if (!now) return [];
    const d = this.#git(repo.root, ["diff-tree", "-r", "--name-status", "--no-renames", "-z", repo.commit, now]);
    if (!d.ok) return [];
    const parts = d.out.split("\0").filter(Boolean);
    const out: { path: string; change: RestoreEntry["change"] }[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const status = parts[i]![0], path = parts[i + 1]!;
      out.push({ path, change: status === "A" ? "remove" : status === "D" ? "recreate" : "revert" });
    }
    return out;
  }

  #apply(repo: RepoSnapshot, diff: { path: string; change: RestoreEntry["change"] }[]): string | undefined {
    const restore: string[] = [];
    for (const { path, change } of diff) {
      if (change === "remove") {
        const root = resolve(repo.root), target = resolve(root, path);
        if (target.startsWith(root + sep)) rmSync(target, { force: true });
      } else restore.push(path);
    }
    if (!restore.length) return undefined;
    const r = this.#git(repo.root, ["checkout", repo.commit, "--pathspec-from-file=-", "--pathspec-file-nul"], { input: `${restore.join("\0")}\0` });
    if (!r.ok) return `could not restore files in ${repo.root}`;
    this.#git(repo.root, ["reset", "-q"]);
    return undefined;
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
    for (const old of dropped) for (const r of old.repos) this.#git(r.root, ["update-ref", "-d", this.#ref(old.id)]);
  }
}
