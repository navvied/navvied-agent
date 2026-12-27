import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { Checkpoints } from "../src/checkpoints.ts";
import { gitEnv } from "../src/git-env.ts";
import { deepestHolding, gitAway, holdsPath, nestedRepositories, pinRepository } from "../src/repository.ts";

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const temp = (): string => { const d = realpathSync(mkdtempSync(join(tmpdir(), "navvied-repo-"))); dirs.push(d); return d; };
const git = (cwd: string, ...args: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8", env: gitEnv() });
const made = (at: string): string => { mkdirSync(at, { recursive: true }); git(at, "init", "-q"); writeFileSync(join(at, "a"), "a"); git(at, "add", "a"); git(at, "commit", "-q", "-m", "a"); return at; };

describe("navvied's own git starts nothing in the background", () => {
  test("a commit made by navvied runs no housekeeping that would go on after it, as git's own maintenance and collection would", () => {
    const d = temp(), trace = join(d, "..", `trace-${Date.now()}`);
    dirs.push(trace);
    for (const args of [["init", "-q"], ["config", "user.email", "t@t"], ["config", "user.name", "t"]]) expect(gitAway(args, { cwd: d }).ok).toBe(true);
    writeFileSync(join(d, "a"), "a");
    expect(gitAway(["add", "a"], { cwd: d }).ok).toBe(true);
    expect(gitAway(["commit", "-q", "-m", "a"], { cwd: d, env: { GIT_TRACE: trace } }).ok).toBe(true);
    expect(existsSync(trace)).toBe(true);
    expect(readFileSync(trace, "utf8")).not.toMatch(/maintenance run|gc --auto/);
  });
});

describe("the pinned repository", () => {
  test("a checkout added from a bare clone, from a bare folder named .bare, or from a submodule is pinned with its shared git folder", () => {
    const at = temp(), source = made(join(at, "source"));
    for (const name of ["repo.git", ".bare"]) {
      const bare = join(at, name), wt = join(at, `wt-${name}`);
      git(at, "clone", "-q", "--bare", source, bare);
      git(bare, "worktree", "add", "-q", wt);
      expect(pinRepository(wt)).toEqual({ workTree: wt, gitDir: join(bare, "worktrees", `wt-${name}`), commonDir: bare });
    }
    const outer = made(join(at, "outer"));
    git(outer, "-c", "protocol.file.allow=always", "submodule", "add", "-q", source, "sub");
    const sub = join(outer, "sub"), wt = join(at, "sub-wt");
    git(sub, "worktree", "add", "-q", wt);
    expect(pinRepository(wt)).toEqual({ workTree: wt, gitDir: join(outer, ".git", "modules", "sub", "worktrees", "sub-wt"), commonDir: join(outer, ".git", "modules", "sub") });
  });

  test("a .git file whose shared folder is not a git folder, or names another checkout, is not believed", () => {
    const at = temp(), main = made(join(at, "main")), wt = join(at, "wt"), other = join(at, "other");
    git(main, "worktree", "add", "-q", wt);
    mkdirSync(other);
    writeFileSync(join(other, ".git"), `gitdir: ${join(main, ".git", "worktrees", "wt")}\n`);
    expect(pinRepository(other)).toBeUndefined();
    const fake = join(at, "fake", "worktrees", "x"), lone = join(at, "lone");
    mkdirSync(fake, { recursive: true }); mkdirSync(lone);
    writeFileSync(join(fake, "commondir"), "../.."); writeFileSync(join(fake, "gitdir"), join(lone, ".git"));
    writeFileSync(join(lone, ".git"), `gitdir: ${fake}\n`);
    expect(pinRepository(lone)).toBeUndefined();
  });

  test("a checkout whose .git points with a relative path is found through a link to it, as git reads the pointer from the real place", () => {
    const d = temp(), main = join(d, "main"), linkedTo = join(d, "deep", "copies"), wt = join(linkedTo, "wt");
    const git = (cwd: string, ...args: string[]): void => { expect(spawnSync("git", args, { cwd, env: gitEnv() }).status).toBe(0); };
    mkdirSync(main); mkdirSync(linkedTo, { recursive: true });
    for (const args of [["init", "-q"], ["config", "user.email", "t@t"], ["config", "user.name", "t"]]) git(main, ...args);
    writeFileSync(join(main, "a"), "a"); git(main, "add", "a"); git(main, "commit", "-q", "-m", "a");
    git(main, "worktree", "add", "-q", wt);
    const admin = readFileSync(join(wt, ".git"), "utf8").replace(/^gitdir: /, "").trim();
    writeFileSync(join(wt, ".git"), `gitdir: ${relative(wt, admin)}\n`);
    const link = join(d, "link");
    symlinkSync(linkedTo, link);
    expect(pinRepository(join(link, "wt"))?.workTree).toBe(realpathSync.native(wt));
  });
  test("a project opened through a link holds its files by their real place", () => {
    const at = temp(), root = made(join(at, "real")), link = join(at, "link");
    symlinkSync(root, link);
    const repo = pinRepository(link)!;
    expect(repo.workTree).toBe(root);
    expect(holdsPath(repo, join(link, "a"))).toBe(true);
    expect(holdsPath(repo, join(link, "not", "there", "yet.ts"))).toBe(true);
    expect(holdsPath(repo, join(at, "elsewhere"))).toBe(false);
  });

  test("a repository inside the project that was there at the start is pinned too, and its checkpoint restores its own files", async () => {
    const root = made(join(temp(), "outer")), inner = made(join(root, "inner"));
    const repos = [pinRepository(root)!, ...(await nestedRepositories(pinRepository(root)!))];
    expect(repos.map((r) => r.workTree)).toEqual([root, inner]);
    expect(deepestHolding(repos, join(inner, "a"))!.workTree).toBe(inner);
    const checkpoints = new Checkpoints({ dir: join(root, "..", "cp"), session: "s", repositoryOf: (p) => deepestHolding(repos, p) });
    const cp = checkpoints.begin("before", [join(inner, "a"), join(root, "a")]);
    expect(cp.repos.map((r) => r.root).sort()).toEqual([inner, root].sort());
    writeFileSync(join(inner, "a"), "changed");
    checkpoints.restore(cp.id);
    expect(git(inner, "diff", "--stat").stdout).toBe("");
  });

});
