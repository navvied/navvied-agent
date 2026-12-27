import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { git, repositoryAt, type Repository } from "./repository.ts";
import { HELPER_WORDS } from "./helper-words.ts";

export interface Isolated {
  dir: string;
  repository: Repository;
  finish(): Promise<string>;
}

const lastLine = (text: string): string => text.trim().split("\n").at(-1) ?? "";

export async function isolate(repo: Repository | undefined, cwd: string): Promise<Isolated | { error: string }> {
  if (!repo) return { error: HELPER_WORDS.noProject };
  const base = mkdtempSync(join(tmpdir(), "navvied-helper-"));
  const made = await git(repo, ["worktree", "add", "--detach", base, "HEAD"]);
  const copy = made.ok ? repositoryAt(base) : undefined;
  if (!copy) {
    rmSync(base, { recursive: true, force: true });
    await git(repo, ["worktree", "prune"]);
    return { error: HELPER_WORDS.copyNotMade(lastLine(made.said || made.out)) };
  }
  const real = (p: string): string => { try { return realpathSync.native(p); } catch { return p; } };
  const dir = join(base, relative(repo.workTree, real(cwd)));
  return {
    dir,
    repository: copy,
    async finish() {
      const changed = await git(copy, ["status", "--porcelain"]);
      if (changed.ok && !changed.out.trim()) {
        await git(repo, ["worktree", "remove", "--force", base]);
        rmSync(base, { recursive: true, force: true });
        return "";
      }
      return HELPER_WORDS.leftInCopy(base);
    },
  };
}
