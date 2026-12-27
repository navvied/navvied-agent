import { RUNS_NOTHING_ARGS, changeIfPossible, cloneShared, isText, listOf, pinRepository, readState, repositoryAt, repositoryGitNow, shaped, writeAtomically, type Repository } from "@navvied/engine";
import { existsSync, lstatSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { ASIDE, BASE_REFS, RENEWING, forgetWorktree, isWorktreeCopy, renew, renewalDone, type OldCopy } from "./copy-renewal.ts";
import { COPY_WORDS } from "./copy-words.ts";
import { asWho, carryExcludes, git, ignoredBy, midOperation, real } from "./copy-git.ts";

const BRANCH_PREFIX = "navvied/";
const MERGE_REFS = "refs/navvied/merge/";
const SHORT_ID = 8;

export interface Copy { conversation: string; folder: string; top: string; path: string; branch: string }
export type Merged = { state: "merged"; files: string[] } | { state: "conflict"; files: string[]; said: string };

const holdsCopies = shaped({ copies: listOf(shaped({ conversation: isText, folder: isText, top: isText, path: isText, branch: isText })) });

const CHECKS_EVERY_OBJECT = ["-c", "fetch.fsckObjects=true", "-c", "transfer.fsckObjects=true"];
const RUNS_A_PROGRAM = /^(core\.(fsmonitor|hookspath|sshcommand|pager|editor|askpass|gitproxy|alternaterefscommand|attributesfile|worktree)|filter\.|diff\.[^.]+\.(textconv|command)|merge\.[^.]+\.driver|include\.|includeif\.|credential\.|sequence\.editor|gpg\.|commit\.gpgsign|tag\.gpgsign|uploadpack\.|receive\.|protocol\.|submodule\.)/i;
const OWN_SCOPES: ReadonlySet<string> = new Set(["local", "worktree"]);


const isLink = (path: string): boolean => { try { return lstatSync(path).isSymbolicLink(); } catch { return false; } };

function foreignGitData(copy: Repository, top: Repository): string | undefined {
  if (existsSync(join(copy.gitDir, "commondir"))) return COPY_WORDS.pointsElsewhere;
  if (["grafts", "attributes"].some((name) => existsSync(join(copy.gitDir, "info", name)))) return COPY_WORDS.graftsOrAttributes;
  const borrowed = readFileSync(join(copy.gitDir, "objects", "info", "alternates"), "utf8").split("\n").filter(Boolean);
  return borrowed.length === 1 && real(borrowed[0]!) === real(join(top.commonDir ?? top.gitDir, "objects")) ? undefined : COPY_WORDS.borrowsElsewhere;
}

async function wrongCopy(copy: Repository | undefined, top: Repository, branch: string): Promise<string | undefined> {
  if (!copy) return COPY_WORDS.notOurs;
  let foreign: string | undefined;
  try { foreign = foreignGitData(copy, top); } catch { foreign = COPY_WORDS.unreadable; }
  if (foreign) return foreign;
  const head = await git(copy, ["symbolic-ref", "-q", "HEAD"]);
  if (!head.ok || head.out !== `refs/heads/${branch}`) return COPY_WORDS.headMoved;
  if (isLink(join(copy.gitDir, "refs", "heads", ...branch.split("/")))) return COPY_WORDS.branchLinked;
  if ((await git(copy, ["symbolic-ref", "-q", `refs/heads/${branch}`])).ok) return COPY_WORDS.branchPointer;
  return undefined;
}

async function settingThatRuns(repo: Repository): Promise<string | undefined> {
  const listed = await git(repo, ["config", "--list", "--show-scope", "-z"]);
  const parts = listed.out.split("\0");
  for (let at = 0; at + 1 < parts.length; at += 2) {
    const scope = parts[at]!, key = parts[at + 1]!.split("\n")[0] ?? "";
    if (OWN_SCOPES.has(scope) && RUNS_A_PROGRAM.test(key)) return key;
  }
  return undefined;
}

const MODULE_DEPTH = 8;

function* moduleConfigs(dir: string, depth = 0): Generator<string> {
  if (depth > MODULE_DEPTH) return;
  let names: string[];
  try { names = readdirSync(dir); } catch { return; }
  for (const name of names) {
    const config = join(dir, name, "config");
    if (existsSync(config)) yield config;
    yield* moduleConfigs(join(dir, name, "modules"), depth + 1);
  }
}

async function moduleSettingThatRuns(top: Repository): Promise<string | undefined> {
  for (const file of moduleConfigs(join(top.commonDir ?? top.gitDir, "modules"))) {
    const listed = await git(top, ["config", "--file", file, "--list", "-z"]);
    const key = listed.out.split("\0").map((entry) => entry.split("\n")[0] ?? "").find((k) => RUNS_A_PROGRAM.test(k));
    if (key) return key;
  }
  return undefined;
}

async function meaningChanged(top: Repository): Promise<string | undefined> {
  if ((await git(top, ["for-each-ref", "--format=%(refname)", "refs/replace"])).out) return COPY_WORDS.replaceRefs;
  if (existsSync(join(top.commonDir ?? top.gitDir, "info", "grafts"))) return COPY_WORDS.grafts;
  return undefined;
}

export async function whyNotMerged(root: string, top: Repository, branch: string): Promise<string | undefined> {
  const copy = repositoryAt(root);
  const wrong = await wrongCopy(copy, top, branch);
  if (wrong) return COPY_WORDS.lookInCopy(wrong, root);
  const meaning = await meaningChanged(top);
  if (meaning) return COPY_WORDS.lookAtGitData(meaning);
  const key = (await settingThatRuns(copy!)) ?? (await settingThatRuns(top)) ?? (await moduleSettingThatRuns(top));
  return key ? COPY_WORDS.settingRuns(key) : undefined;
}


export function projectOf(folder: string): string | undefined {
  const repo = pinRepository(folder);
  return repo && repositoryGitNow(repo, ["rev-parse", "--verify", "--quiet", "HEAD"]).ok ? repo.workTree : undefined;
}

class NotMerged extends Error {}

export class CopyBook {
  #copies: Copy[] | undefined;
  readonly #renewals = new Map<string, Promise<void>>();
  readonly #leftAsItIs = new Map<string, string>();

  constructor(private readonly file: string, private readonly root: string) {}

  list(): readonly Copy[] { return (this.#copies ??= readState<{ copies: Copy[] }>(this.file, holdsCopies)?.copies ?? []); }

  of(conversation: string): Copy | undefined { return this.list().find((c) => c.conversation === conversation); }

  async make(conversation: string, folder: string): Promise<Copy | { error: string }> {
    const repo = pinRepository(folder), head = repo && (await git(repo, ["rev-parse", "--verify", "HEAD^{commit}"]));
    if (!repo || !head?.ok) return { error: COPY_WORDS.noProject };
    const branch = `${BRANCH_PREFIX}${conversation.slice(0, SHORT_ID)}`, path = join(this.root, conversation);
    const cloned = cloneShared(repo, path), copied = cloned.ok ? repositoryAt(path) : undefined;
    if (!copied) { rmSync(path, { recursive: true, force: true }); return { error: COPY_WORDS.notMade(cloned.said.split("\n").at(-1) ?? "") }; }
    carryExcludes(repo, copied.gitDir);
    const branched = await git(copied, ["checkout", "-q", "-b", branch, head.out]);
    if (!branched.ok) { rmSync(path, { recursive: true, force: true }); return { error: COPY_WORDS.notMade(branched.out.split("\n").at(-1) ?? "") }; }
    const copy: Copy = { conversation, folder, top: repo.workTree, path: join(path, relative(repo.workTree, real(folder))), branch };
    this.#save([...this.list().filter((c) => c.conversation !== conversation), copy]);
    return copy;
  }

  renewWorktreeCopies(failed: (error: unknown) => void): Promise<void> {
    const projects = new Map<string, Promise<void>>();
    for (const copy of this.list()) {
      const mine = (projects.get(copy.top) ?? Promise.resolve()).then(() => this.#renewOne(copy)).catch(failed);
      projects.set(copy.top, mine);
      this.#renewals.set(copy.conversation, mine);
    }
    return Promise.all(projects.values()).then(() => undefined);
  }

  renewed(conversation: string): Promise<void> { return this.#renewals.get(conversation) ?? Promise.resolve(); }

  leftAsItIs(conversation: string): string | undefined {
    const said = this.#leftAsItIs.get(conversation);
    this.#leftAsItIs.delete(conversation);
    return said;
  }

  async #renewOne(copy: Copy): Promise<void> {
    const old = this.#oldOf(copy);
    if (!old || ![old.root, `${old.root}${ASIDE}`, `${old.root}${RENEWING}`].some((at, n) => (n ? existsSync(at) : isWorktreeCopy(at)))) return;
    let done = await renew(old);
    if (done.state === "held" && (await renewalDone(old.top))) done = await renew(old);
    if (done.state === "busy") this.#leftAsItIs.set(copy.conversation, done.said);
  }

  #oldOf(copy: Copy): OldCopy | undefined {
    const top = repositoryAt(copy.top);
    return top && { conversation: copy.conversation, root: this.#rootOf(copy), top, branch: copy.branch };
  }

  async merge(copy: Copy, title: string): Promise<Merged> {
    await this.renewed(copy.conversation);
    const top = repositoryAt(copy.top);
    if (!top) return { state: "conflict", files: [], said: COPY_WORDS.projectMoved };
    const root = this.#rootOf(copy), own = `refs/heads/${copy.branch}`, taken = `${MERGE_REFS}${copy.conversation}`;
    const checked = async (repo: Repository, args: string[]): Promise<{ ok: boolean; out: string }> => { const refused = await whyNotMerged(root, top, copy.branch); if (refused) throw new NotMerged(refused); return git(repo, args); };
    const must = async (repo: Repository, args: string[]): Promise<string> => { const done = await checked(repo, args); if (!done.ok) throw new NotMerged(COPY_WORDS.notMerged(done.out.split("\n").at(-1) ?? "")); return done.out; };
    try {
      const mine = repositoryAt(root);
      if (!mine) throw new NotMerged(COPY_WORDS.lookInCopy(COPY_WORDS.notOurs, root));
      if (midOperation(mine.gitDir)) throw new NotMerged(COPY_WORDS.midOperation(root));
      await must(mine, ["rev-parse", "--verify", `${own}^{commit}`]);
      carryExcludes(top, mine.gitDir);
      await must(mine, ["add", "-A"]);
      await this.#leaveIgnored(mine, top, await must(top, ["rev-parse", "--verify", "HEAD^{commit}"]), must);
      const tree = await must(mine, ["write-tree"]), parent = await must(mine, ["rev-parse", "--verify", `${own}^{commit}`]);
      if (tree !== (await must(mine, ["rev-parse", `${parent}^{tree}`]))) await must(mine, ["update-ref", own, await must(mine, [...(await asWho(mine)), "commit-tree", tree, "-p", parent, "-m", title]), parent]);
      await must(top, [...CHECKS_EVERY_OBJECT, "fetch", "-q", "--no-tags", "--no-write-fetch-head", `--upload-pack=git ${RUNS_NOTHING_ARGS.join(" ")} upload-pack`, mine.gitDir, `+${own}:${taken}`]);
      const files = (await must(top, ["diff", "--name-only", `HEAD...${taken}`])).split("\n").filter(Boolean);
      return await this.#finish(copy, top, files, await checked(top, [...(await asWho(top)), "merge", "--no-edit", "--no-ff", "-m", COPY_WORDS.mergeMessage(copy.branch), taken]));
    } catch (error) {
      if (error instanceof NotMerged) return { state: "conflict", files: [], said: error.message };
      throw error;
    } finally {
      await git(top, ["update-ref", "-d", taken]);
    }
  }

  async #leaveIgnored(mine: Repository, top: Repository, projectHead: string, must: (repo: Repository, args: string[]) => Promise<string>): Promise<void> {
    const added = (await must(mine, ["diff-index", "--cached", "--name-only", "-z", "--diff-filter=A", projectHead])).split("\0").filter(Boolean);
    const ignored = ignoredBy(top, added);
    if (!ignored) throw new NotMerged(COPY_WORDS.notMerged(COPY_WORDS.ignoredUnknown));
    if (!ignored.length) return;
    const removed = repositoryGitNow(mine, ["rm", "--cached", "-q", "--pathspec-from-file=-", "--pathspec-file-nul"], { input: ignored.join("\0") });
    if (!removed.ok) throw new NotMerged(COPY_WORDS.notMerged(removed.said.split("\n").at(-1) ?? ""));
  }

  async #finish(copy: Copy, top: Repository, files: string[], merged: { ok: boolean; out: string }): Promise<Merged> {
    if (!merged.ok) {
      const conflicted = (await git(top, ["diff", "--name-only", "--diff-filter=U"])).out.split("\n").filter(Boolean);
      await git(top, ["merge", "--abort"]);
      return { state: "conflict", files: conflicted.length ? conflicted : files, said: merged.out.split("\n").at(-1) ?? "" };
    }
    await this.drop(copy);
    return { state: "merged", files };
  }

  async drop(copy: Copy): Promise<void> {
    await this.renewed(copy.conversation);
    const old = this.#oldOf(copy), root = this.#rootOf(copy);
    if (old) {
      const base = await git(old.top, ["rev-parse", "--verify", `${BASE_REFS}${copy.conversation}`]), branch = await git(old.top, ["rev-parse", "--verify", `refs/heads/${copy.branch}`]);
      if (isWorktreeCopy(root)) await forgetWorktree(old, root, branch.ok ? branch.out : undefined);
      if (existsSync(`${root}${ASIDE}`)) await forgetWorktree(old, `${root}${ASIDE}`, base.ok ? base.out : undefined);
      if (base.ok) await git(old.top, ["update-ref", "-d", `${BASE_REFS}${copy.conversation}`, base.out]);
    }
    for (const at of [root, `${root}${RENEWING}`]) rmSync(at, { recursive: true, force: true });
    this.#save(this.list().filter((c) => c.conversation !== copy.conversation));
  }

  #rootOf(copy: Copy): string { return join(this.root, copy.conversation); }

  #save(copies: Copy[]): void {
    changeIfPossible(this.file, () => {
      writeAtomically(this.file, JSON.stringify({ version: 1, copies }));
      this.#copies = copies;
    });
  }
}
