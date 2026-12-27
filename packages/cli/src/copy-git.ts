import { repositoryGit, repositoryGitNow, writeAtomically, type Repository } from "@navvied/engine";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

const STAND_IN = ["-c", "user.name=navvied", "-c", "user.email=navvied@localhost"];
const EXCLUDE_FILE = ["info", "exclude"] as const;
const PROJECT_WAYS = /^(filter\.[^.]+\.(clean|smudge|process|required)|core\.(autocrlf|eol|safecrlf)|lfs\..+)$/i;
const FROM_THE_COMMAND_LINE = "command";
const MID_OPERATION = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "BISECT_LOG", "sequencer"];
const CHECK_IGNORE_ANSWERED: ReadonlySet<number | null> = new Set([0, 1]);
const BARE_TRUE = "true";

export const GIT_FOLDER = ".git";
export const real = (path: string): string => { try { return realpathSync.native(path); } catch { return path; } };
export const commonOf = (repo: Repository): string => repo.commonDir ?? repo.gitDir;

export const git = async (repo: Repository, args: readonly string[]): Promise<{ ok: boolean; out: string }> => { const r = await repositoryGit(repo, args); return { ok: r.ok, out: (r.ok ? r.out : r.said || r.out).trim() }; };

export const asWho = async (repo: Repository): Promise<string[]> => { const named = await git(repo, ["config", "user.name"]), mailed = await git(repo, ["config", "user.email"]); return named.ok && named.out && mailed.ok && mailed.out ? [] : STAND_IN; };

export function carryExcludes(top: Repository, copyGitDir: string): void {
  let rules = "";
  try { rules = readFileSync(join(commonOf(top), ...EXCLUDE_FILE), "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  mkdirSync(join(copyGitDir, EXCLUDE_FILE[0]), { recursive: true });
  writeAtomically(join(copyGitDir, ...EXCLUDE_FILE), rules);
}

export async function projectWays(top: Repository): Promise<string[]> {
  const listed = (await git(top, ["config", "--list", "--show-scope", "-z"])).out.split("\0");
  const ways: string[] = [];
  for (let at = 0; at + 1 < listed.length; at += 2) {
    const entry = listed[at + 1]!, cut = entry.indexOf("\n"), key = cut < 0 ? entry : entry.slice(0, cut), value = cut < 0 ? BARE_TRUE : entry.slice(cut + 1);
    if (listed[at] !== FROM_THE_COMMAND_LINE && PROJECT_WAYS.test(key)) ways.push("-c", `${key}=${value}`);
  }
  return ways;
}

export const midOperation = (gitDir: string): boolean => MID_OPERATION.some((name) => existsSync(join(gitDir, name)));

export function ignoredBy(top: Repository, paths: readonly string[]): string[] | undefined {
  if (!paths.length) return [];
  const asked = repositoryGitNow(top, ["check-ignore", "--no-index", "--stdin", "-z"], { input: paths.join("\0") });
  return CHECK_IGNORE_ANSWERED.has(asked.code) ? asked.out.split("\0").filter(Boolean) : undefined;
}
