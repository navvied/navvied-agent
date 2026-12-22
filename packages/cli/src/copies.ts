import { ChildEnv, changeIfPossible, execFile, gitEnv, spawnSync, isText, listOf, readState, shaped, writeAtomically } from "@navvied/engine";
import { realpathSync, rmSync } from "node:fs";
import { join, relative } from "node:path";

const GIT_WAIT_MS = 60_000;
const BRANCH_PREFIX = "navvied/";
const SHORT_ID = 8;

export interface Copy { conversation: string; folder: string; top: string; path: string; branch: string }
export type Merged = { state: "merged"; files: string[] } | { state: "conflict"; files: string[]; said: string };

const holdsCopies = shaped({ copies: listOf(shaped({ conversation: isText, folder: isText, top: isText, path: isText, branch: isText })) });
const env = (): ChildEnv => ChildEnv.scrubbed(gitEnv()).with({ GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" });
const real = (path: string): string => { try { return realpathSync.native(path); } catch { return path; } };

const git = (cwd: string, args: string[]): Promise<{ ok: boolean; out: string }> =>
  new Promise((done) => execFile("git", args, { cwd, timeout: GIT_WAIT_MS, env: env() }, (error, out, said) => done({ ok: !error, out: (error ? said || out : out).trim() })));

const STAND_IN = ["-c", "user.name=navvied", "-c", "user.email=navvied@localhost"];
const asWho = async (cwd: string): Promise<string[]> => ((await git(cwd, ["config", "user.email"])).out ? [] : STAND_IN);

export function projectOf(folder: string): string | undefined {
  const asked = spawnSync("git", ["rev-parse", "--show-toplevel", "--verify", "--quiet", "HEAD"], { cwd: folder, env: env(), encoding: "utf8", timeout: GIT_WAIT_MS });
  const [top, head] = asked.stdout.trim().split("\n");
  if (!head) return undefined;
  return asked.status === 0 && top ? real(top) : undefined;
}

export class CopyBook {
  #copies: Copy[] | undefined;

  constructor(private readonly file: string, private readonly root: string) {}

  list(): readonly Copy[] { return (this.#copies ??= readState<{ copies: Copy[] }>(this.file, holdsCopies)?.copies ?? []); }

  of(conversation: string): Copy | undefined { return this.list().find((c) => c.conversation === conversation); }

  async make(conversation: string, folder: string): Promise<Copy | { error: string }> {
    const top = projectOf(folder);
    if (!top) return { error: "This folder is not a git project with a commit, so no copy of it can be made." };
    const branch = `${BRANCH_PREFIX}${conversation.slice(0, SHORT_ID)}`;
    const path = join(this.root, conversation);
    const made = await git(top, ["worktree", "add", "-b", branch, path, "HEAD"]);
    if (!made.ok) return { error: `No copy of the project could be made: ${made.out.split("\n").at(-1) ?? ""}` };
    const copy: Copy = { conversation, folder: real(folder), top, path: join(path, relative(top, real(folder))), branch };
    this.#save([...this.list().filter((c) => c.conversation !== conversation), copy]);
    return copy;
  }

  async merge(copy: Copy, title: string): Promise<Merged> {
    const root = this.#rootOf(copy);
    await git(root, ["add", "-A"]);
    if (!(await git(root, ["diff", "--cached", "--quiet"])).ok) await git(root, [...(await asWho(root)), "commit", "-q", "-m", title]);
    const files = (await git(copy.top, ["diff", "--name-only", `HEAD...${copy.branch}`])).out.split("\n").filter(Boolean);
    const merged = await git(copy.top, [...(await asWho(copy.top)), "merge", "--no-edit", "--no-ff", copy.branch]);
    if (!merged.ok) {
      const conflicted = (await git(copy.top, ["diff", "--name-only", "--diff-filter=U"])).out.split("\n").filter(Boolean);
      await git(copy.top, ["merge", "--abort"]);
      return { state: "conflict", files: conflicted.length ? conflicted : files, said: merged.out.split("\n").at(-1) ?? "" };
    }
    await this.drop(copy);
    return { state: "merged", files };
  }

  async drop(copy: Copy): Promise<void> {
    await git(copy.top, ["worktree", "remove", "--force", this.#rootOf(copy)]);
    await git(copy.top, ["branch", "-D", copy.branch]);
    rmSync(this.#rootOf(copy), { recursive: true, force: true });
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
