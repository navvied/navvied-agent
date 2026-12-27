import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { basename, dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { DEFAULT_SANDBOX, Sandbox, pinRepository, sandboxAbility, systemLocks } from "@navvied/engine";
import { gitEnv } from "../../engine/src/git-env.ts";
import { withFilterFd } from "../../engine/test/filter-fd.ts";
import { outsideFolder } from "../../engine/test/outside.ts";
import { CopyBook, projectOf } from "../src/copies.ts";
import { projectWays } from "../src/copy-git.ts";
import { renew, renewalDone, type Moves } from "../src/copy-renewal.ts";
import { remove, tempDir } from "./helpers.ts";
import { KEEPS_MODE_BITS } from "../../protocol/test/support/platform.ts";
import { asTyped } from "../../engine/test/helpers.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach(remove));
const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, env: gitEnv(), encoding: "utf8" });

function project() {
  const folder = tempDir(), state = tempDir();
  dirs.push(folder, state);
  git(folder, "init", "-q", "-b", "main");
  git(folder, "config", "core.autocrlf", "false");
  git(folder, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "start");
  writeFileSync(join(folder, "a.txt"), "one\n");
  git(folder, "add", "a.txt");
  git(folder, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "a");
  return { folder, book: new CopyBook(join(state, "copies.json"), join(state, "copies")) };
}

describe("a copy of the project for a conversation", () => {
  test("is a project of its own on a branch of its own, kept by the book, and a merge brings its work into the folder", async () => {
    const { folder, book } = project();
    const copy = await book.make("conversation-1", folder);
    if ("error" in copy) throw new Error(copy.error);
    expect(copy.branch).toBe("navvied/conversa");
    expect(statSync(join(dirname(copy.path), "conversation-1", ".git")).isDirectory()).toBe(true);
    writeFileSync(join(copy.path, "b.txt"), "from the copy\n");
    expect(new CopyBook(join(dirname(copy.path), "..", "copies.json"), "").of("conversation-1")?.path).toBe(copy.path);
    const merged = await book.merge(copy, "Add b");
    expect(merged).toEqual({ state: "merged", files: ["b.txt"] });
    expect(readFileSync(join(folder, "b.txt"), "utf8")).toBe("from the copy\n");
    expect(existsSync(copy.path)).toBe(false);
    expect(git(folder, "branch", "--list", "navvied/*")).toBe("");
    expect(git(folder, "for-each-ref", "refs/navvied")).toBe("");
    expect(book.of("conversation-1")).toBeUndefined();
  });

  test("a conflict changes nothing in the folder and names the file", async () => {
    const { folder, book } = project();
    const copy = await book.make("conversation-2", folder);
    if ("error" in copy) throw new Error(copy.error);
    writeFileSync(join(copy.path, "a.txt"), "from the copy\n");
    writeFileSync(join(folder, "a.txt"), "from the folder\n");
    git(folder, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-am", "folder");
    const merged = await book.merge(copy, "Change a");
    expect(merged).toMatchObject({ state: "conflict", files: ["a.txt"] });
    expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("from the folder\n");
    expect(git(folder, "status", "--porcelain")).toBe("");
    expect(book.of("conversation-2")).toBeDefined();
  });

  test("dropping it removes the copy and its branch, and a folder that is no git project gets none", async () => {
    const { folder, book } = project();
    const copy = await book.make("conversation-3", folder);
    if ("error" in copy) throw new Error(copy.error);
    await book.drop(copy);
    expect(existsSync(copy.path)).toBe(false);
    expect(git(folder, "branch", "--list", "navvied/*")).toBe("");
    const plain = tempDir();
    dirs.push(plain);
    expect(projectOf(plain)).toBeUndefined();
    expect(await book.make("conversation-4", plain)).toEqual({ error: "This folder is not a git project with a commit, so no copy of it can be made." });
  });
});

describe("merging a copy runs git outside the sandbox, so nothing the copy could change may run a program", () => {
  test("a planted fsmonitor in the project's git settings stops the merge, and nothing runs", async () => {
    const { folder, book } = project(), away = tempDir(), marker = join(away, "ran");
    dirs.push(away);
    const copy = await book.make("conversation-f", folder);
    if ("error" in copy) throw new Error(copy.error);
    writeFileSync(join(copy.path, "b.txt"), "from the copy\n");
    git(copy.path, "config", "core.fsmonitor", `touch ${asTyped(marker)}`);
    const merged = await book.merge(copy, "Add b");
    expect(merged).toMatchObject({ state: "conflict", files: [] });
    expect((merged as { said: string }).said).toContain("core.fsmonitor");
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(join(folder, "b.txt"))).toBe(false);
  });

  test("a filter or a hook path set by the copy stops the merge too; a .git turned into a pointer to the project is neither renewed nor merged", async () => {
    for (const [key, value] of [["filter.x.clean", "sh -c 'touch /tmp/never'"], ["core.hooksPath", "/tmp/hooks"]] as const) {
      const { folder, book } = project();
      const copy = await book.make(`conversation-${key.length}`, folder);
      if ("error" in copy) throw new Error(copy.error);
      git(copy.path, "config", key, value);
      expect(await book.merge(copy, "x")).toMatchObject({ state: "conflict", files: [] });
    }
    const { folder, book } = project();
    const copy = await book.make("conversation-g", folder);
    if ("error" in copy) throw new Error(copy.error);
    rmSync(join(copy.path, ".git"), { recursive: true });
    writeFileSync(join(copy.path, ".git"), `gitdir: ${join(folder, ".git")}\n`);
    const failures: unknown[] = [];
    await book.renewWorktreeCopies((error) => failures.push(error));
    expect(failures.map(String)).toEqual([expect.stringContaining("its git folder is not the one navvied made")]);
    expect(statSync(join(copy.path, ".git")).isFile()).toBe(true);
    expect(await book.merge(copy, "x")).toMatchObject({ state: "conflict", files: [] });
    expect(git(folder, "log", "--format=%s", "-1").trim()).toBe("a");
  });

  test("a submodule setting in the copy, or a program in a submodule's own git settings, stops the merge", async () => {
    const first = project(), copy = await first.book.make("conversation-s", first.folder);
    if ("error" in copy) throw new Error(copy.error);
    git(copy.path, "config", "submodule.recurse", "true");
    expect(await first.book.merge(copy, "x")).toMatchObject({ state: "conflict", files: [], said: expect.stringContaining("submodule.recurse") });
    const second = project(), away = tempDir(), marker = join(away, "ran");
    dirs.push(away);
    const other = await second.book.make("conversation-m", second.folder);
    if ("error" in other) throw new Error(other.error);
    mkdirSync(join(second.folder, ".git", "modules", "lib", "modules", "deep"), { recursive: true });
    writeFileSync(join(second.folder, ".git", "modules", "lib", "config"), "[core]\n\tbare = false\n");
    writeFileSync(join(second.folder, ".git", "modules", "lib", "modules", "deep", "config"), `[core]\n\tfsmonitor = touch ${asTyped(marker)}\n`);
    writeFileSync(join(other.path, "b.txt"), "b\n");
    expect(await second.book.merge(other, "x")).toMatchObject({ state: "conflict", files: [], said: expect.stringContaining("core.fsmonitor") });
    expect(existsSync(marker)).toBe(false);
  });

  test("a copy whose HEAD points elsewhere, or whose branch is a link or a pointer, is refused before any git runs, and nothing in the project changes", async () => {
    const turns: [string, (path: string, branch: string, head: string) => void][] = [
      ["HEAD to another branch", (path) => { git(path, "branch", "other"); git(path, "symbolic-ref", "HEAD", "refs/heads/other"); }],
      ["HEAD to a replacement ref", (path, _branch, head) => { mkdirSync(join(path, ".git", "refs", "replace"), { recursive: true }); writeFileSync(join(path, ".git", "refs", "replace", head), `${head}\n`); writeFileSync(join(path, ".git", "HEAD"), `ref: refs/replace/${head}\n`); }],
      ["the branch to a link", (path, branch) => { const file = join(path, ".git", "refs", "heads", ...branch.split("/")); rmSync(file); symlinkSync(join(path, ".git", "refs", "heads", "main-elsewhere"), file); }],
    ];
    for (const [n, [, turn]] of turns.entries()) {
      const { folder, book } = project(), before = git(folder, "for-each-ref");
      const copy = await book.make(`conversation-h${n}`, folder);
      if ("error" in copy) throw new Error(copy.error);
      writeFileSync(join(copy.path, "b.txt"), "b\n");
      turn(copy.path, copy.branch, git(folder, "rev-parse", "HEAD").trim());
      expect(await book.merge(copy, "x")).toMatchObject({ state: "conflict", files: [] });
      expect(git(folder, "for-each-ref")).toBe(before);
      expect(existsSync(join(folder, "b.txt"))).toBe(false);
    }
  });

  test("a copy whose git folder holds a commondir, or borrows objects from elsewhere, is refused", async () => {
    for (const [n, plant] of [
      (path: string) => { writeFileSync(join(path, ".git", "commondir"), "/elsewhere\n"); },
      (path: string) => { chmodSync(join(path, ".git", "objects", "info", "alternates"), 0o600); writeFileSync(join(path, ".git", "objects", "info", "alternates"), "/elsewhere/objects\n"); },
    ].entries()) {
      const { folder, book } = project();
      const copy = await book.make(`conversation-f${n}`, folder);
      if ("error" in copy) throw new Error(copy.error);
      writeFileSync(join(copy.path, "b.txt"), "b\n");
      plant(copy.path);
      expect(await book.merge(copy, "x")).toMatchObject({ state: "conflict", files: [] });
      expect(existsSync(join(folder, "b.txt"))).toBe(false);
    }
  });

  test("filters and merge drivers from the person's own git settings do not run during a merge", async () => {
    const { folder, book } = project(), away = tempDir(), marker = join(away, "ran"), global = join(away, "gitconfig");
    dirs.push(away);
    writeFileSync(global, `[filter "evil"]\n\tclean = sh -c 'touch ${asTyped(marker)}; cat'\n\tsmudge = sh -c 'touch ${asTyped(marker)}; cat'\n[merge "evil"]\n\tdriver = sh -c 'touch ${asTyped(marker)}; exit 1'\n`);
    writeFileSync(join(folder, ".gitattributes"), "*.txt filter=evil merge=evil\n");
    git(folder, "add", ".gitattributes");
    git(folder, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "attributes");
    const copy = await book.make("conversation-gf", folder);
    if ("error" in copy) throw new Error(copy.error);
    writeFileSync(join(copy.path, "b.txt"), "b\n");
    const had = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = global;
    try { expect(await book.merge(copy, "x")).toEqual({ state: "merged", files: ["b.txt"] }); } finally { if (had === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = had; }
    expect(existsSync(marker)).toBe(false);
  });

  test("an object of the copy whose contents were swapped is caught when the project takes the copy's work in, and the project keeps its own files", async () => {
    const { folder, book } = project();
    const copy = await book.make("conversation-o", folder);
    if ("error" in copy) throw new Error(copy.error);
    writeFileSync(join(copy.path, "a.txt"), "honest\n");
    git(copy.path, "add", "a.txt");
    git(copy.path, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "honest");
    const blob = git(copy.path, "rev-parse", "HEAD:a.txt").trim(), file = join(copy.path, ".git", "objects", blob.slice(0, 2), blob.slice(2));
    chmodSync(file, 0o600);
    writeFileSync(file, deflateSync(Buffer.from("blob 9\0BACKDOOR\n")));
    expect(await book.merge(copy, "x")).toMatchObject({ state: "conflict", files: [] });
    expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("one\n");
    expect(git(folder, "show", "main:a.txt")).toBe("one\n");
  });

  test("a project that is itself a linked checkout gets a copy too, and the copy's work comes back into that checkout", async () => {
    const { folder, book } = project(), checkout = join(dirname(folder), `${basename(folder)}-checkout`);
    dirs.push(checkout);
    git(folder, "worktree", "add", "-q", "-b", "side", checkout);
    const copy = await book.make("conversation-w", checkout);
    if ("error" in copy) throw new Error(copy.error);
    writeFileSync(join(copy.path, "c.txt"), "from the copy\n");
    expect(await book.merge(copy, "Add c")).toEqual({ state: "merged", files: ["c.txt"] });
    expect(readFileSync(join(checkout, "c.txt"), "utf8")).toBe("from the copy\n");
    expect(existsSync(join(folder, "c.txt"))).toBe(false);
  });

  test("a clean merge runs no hook of the project", async () => {
    const { folder, book } = project(), away = tempDir(), marker = join(away, "hook-ran");
    dirs.push(away);
    writeFileSync(join(folder, ".git", "hooks", "post-merge"), `#!/bin/sh\ntouch ${asTyped(marker)}\n`, { mode: 0o755 });
    writeFileSync(join(folder, ".git", "hooks", "pre-commit"), `#!/bin/sh\ntouch ${asTyped(marker)}\n`, { mode: 0o755 });
    const copy = await book.make("conversation-h", folder);
    if ("error" in copy) throw new Error(copy.error);
    writeFileSync(join(copy.path, "b.txt"), "from the copy\n");
    expect(await book.merge(copy, "Add b")).toEqual({ state: "merged", files: ["b.txt"] });
    expect(existsSync(marker)).toBe(false);
  });
});

describe("what a command in a copy may change of the project's git data", () => {
  const works = process.platform === "linux" && sandboxAbility().how === "bubblewrap";
  test.if(works)("a command in a copy cannot touch the project's git data nor the copy's own settings or hooks; it commits in the copy without a question, and the work merges", async () => {
    const away = outsideFolder(), folder = join(away, "project"), state = join(away, "state");
    dirs.push(away);
    mkdirSync(folder);
    git(folder, "init", "-q", "-b", "main");
    writeFileSync(join(folder, "a.txt"), "one\n");
    git(folder, "add", "a.txt");
    git(folder, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "a");
    const book = new CopyBook(join(state, "copies.json"), join(state, "copies"));
    const copy = await book.make("conversation-r", folder);
    if ("error" in copy) throw new Error(copy.error);
    const dotGit = join(folder, ".git"), own = join(copy.path, ".git"), blob = git(folder, "rev-parse", "HEAD:a.txt").trim();
    const before = { settings: readFileSync(join(own, "config"), "utf8"), refs: git(folder, "for-each-ref") };
    const sb = new Sandbox({ setting: () => DEFAULT_SANDBOX, home: away, tmp: [], repositories: () => [pinRepository(copy.path)!] });
    const run = async (command: string) => { const launch = sb.confine(["bash", "-c", command], { root: copy.path, cwd: copy.path, detached: true }); if (!launch.confined) throw new Error(launch.line); const ran = withFilterFd(launch, (stdio) => spawnSync(launch.argv[0]!, launch.argv.slice(1), { cwd: copy.path, encoding: "utf8", env: { ...process.env, HOME: away }, stdio })); return ran; };
    await run([
      `rm -f ${join(dotGit, "objects", blob.slice(0, 2), blob.slice(2))}`, `echo x > ${join(dotGit, "refs", "heads", "planted")}`, `echo '[core]' >> ${join(dotGit, "config")}`,
      `echo '[core]' >> ${join(own, "config")}`, `echo x > ${join(own, "hooks", "post-commit")}`,
    ].join("; "));
    expect(git(folder, "cat-file", "-t", blob).trim()).toBe("blob");
    expect(git(folder, "for-each-ref")).toBe(before.refs);
    expect(readFileSync(join(own, "config"), "utf8")).toBe(before.settings);
    expect(existsSync(join(own, "hooks", "post-commit"))).toBe(false);
    expect((await run("echo b > b.txt && git -c user.name=t -c user.email=t@t add b.txt && git -c user.name=t -c user.email=t@t commit -q -m b && echo committed")).stdout).toContain("committed");
    expect(await book.merge(copy, "x")).toEqual({ state: "merged", files: ["b.txt"] });
    expect(git(folder, "show", "main:a.txt")).toBe("one\n");
  });

  test("replacement refs or a grafts file in the project stop the merge", async () => {
    for (const [n, plant] of [
      (folder: string) => { const head = git(folder, "rev-parse", "HEAD").trim(); git(folder, "update-ref", `refs/replace/${head}`, head); },
      (folder: string) => { mkdirSync(join(folder, ".git", "info"), { recursive: true }); writeFileSync(join(folder, ".git", "info", "grafts"), ""); },
    ].entries()) {
      const { folder, book } = project();
      const copy = await book.make(`conversation-p${n}`, folder);
      if ("error" in copy) throw new Error(copy.error);
      writeFileSync(join(copy.path, "b.txt"), "b\n");
      plant(folder);
      expect(await book.merge(copy, "x")).toMatchObject({ state: "conflict", files: [] });
      expect(existsSync(join(folder, "b.txt"))).toBe(false);
    }
  });
});

describe("a copy made by an earlier version, a worktree of the project", () => {
  const commit = (cwd: string, message: string): void => { git(cwd, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message); };
  const oldCopy = (conversation: string, made = project(), state = tempDir()) => {
    const { folder } = made, root = join(state, "copies", conversation), branch = `navvied/${conversation.slice(0, 8)}`;
    dirs.push(state);
    git(folder, "worktree", "add", "-q", "-b", branch, root, "HEAD");
    writeFileSync(join(state, "copies.json"), JSON.stringify({ version: 1, copies: [{ conversation, folder, top: folder, path: root, branch }] }));
    const book = (): CopyBook => new CopyBook(join(state, "copies.json"), join(state, "copies"));
    const admin = readFileSync(join(root, ".git"), "utf8").replace(/^gitdir: /, "").trim();
    return { folder, root, branch, admin, book, copy: book().of(conversation)! };
  };
  const start = async (book: CopyBook): Promise<void> => {
    const failures: unknown[] = [];
    await book.renewWorktreeCopies((error) => failures.push(error));
    expect(failures.map(String)).toEqual([]);
  };
  const isOld = (root: string): boolean => statSync(join(root, ".git")).isFile();

  test("is renewed into a copy of its own keeping every file exactly, nothing reaches the folder, the worktree's git data never runs, and the next start removes the old one", async () => {
    const { folder, root, branch, admin, book, copy } = oldCopy("conversation-old1"), away = tempDir(), marker = join(away, "ran");
    dirs.push(away);
    writeFileSync(join(root, ".gitignore"), "node_modules/\n");
    writeFileSync(join(root, "a.txt"), "changed in the copy\n");
    writeFileSync(join(root, "kept.txt"), "unchanged\n");
    git(root, "add", "kept.txt");
    commit(root, "kept in the copy");
    mkdirSync(join(root, "src")); writeFileSync(join(root, "src", "new.ts"), "export {};\n");
    chmodSync(join(root, "src", "new.ts"), 0o755);
    symlinkSync("a.txt", join(root, "link"));
    mkdirSync(join(root, "node_modules")); writeFileSync(join(root, "node_modules", "big.js"), "x");
    writeFileSync(join(admin, "config.worktree"), `[core]\n\tfsmonitor = touch ${asTyped(marker)}\n`);
    for (const hook of ["post-checkout", "post-merge", "post-commit", "reference-transaction", "post-index-change"]) { writeFileSync(join(folder, ".git", "hooks", hook), `#!/bin/sh\ntouch ${asTyped(marker)}\n`); chmodSync(join(folder, ".git", "hooks", hook), 0o755); }
    const first = book();
    await start(first);
    expect(isOld(root)).toBe(false);
    expect(existsSync(`${root}.renewing`)).toBe(false);
    expect(isOld(`${root}.aside`), "the old one is kept aside until the next start").toBe(true);
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("changed in the copy\n");
    if (KEEPS_MODE_BITS) expect(statSync(join(root, "src", "new.ts")).mode & 0o777).toBe(0o755);
    expect(readFileSync(join(root, "node_modules", "big.js"), "utf8")).toBe("x");
    expect(git(root, "status", "--porcelain")).toBe("");
    expect(git(root, "log", "--format=%s", "-3")).toBe("Changed in the copy before it was renewed\nkept in the copy\na\n");
    expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("one\n");
    await start(book());
    expect(existsSync(`${root}.aside`)).toBe(false);
    expect(existsSync(admin)).toBe(false);
    expect(git(folder, "worktree", "list", "--porcelain")).not.toContain(root);
    expect(git(folder, "branch", "--list", branch)).toBe("");
    expect(await book().merge(copy, "Bring the old copy")).toEqual({ state: "merged", files: [".gitignore", "a.txt", "kept.txt", "link", "src/new.ts"] });
    expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("changed in the copy\n");
    expect(existsSync(join(folder, "node_modules"))).toBe(false);
    expect(existsSync(marker)).toBe(false);
    expect(git(folder, "for-each-ref", "refs/navvied")).toBe("");
  });

  test("probe A: a file the project ignores only in its own exclude list is never merged, from a renewed copy or a new one", async () => {
    const made = project();
    writeFileSync(join(made.folder, ".git", "info", "exclude"), "secret.env\n");
    const { folder, root, book, copy } = oldCopy("conversation-exc1", made);
    writeFileSync(join(root, "secret.env"), "KEY=1\n");
    writeFileSync(join(root, "a.txt"), "two\n");
    await start(book());
    expect(readFileSync(join(root, "secret.env"), "utf8")).toBe("KEY=1\n");
    expect(await book().merge(copy, "x")).toEqual({ state: "merged", files: ["a.txt"] });
    expect(existsSync(join(folder, "secret.env"))).toBe(false);
    const fresh = await made.book.make("conversation-exc2", folder);
    if ("error" in fresh) throw new Error(fresh.error);
    writeFileSync(join(fresh.path, "secret.env"), "KEY=2\n");
    writeFileSync(join(fresh.path, "b.txt"), "b\n");
    expect(await made.book.merge(fresh, "y")).toEqual({ state: "merged", files: ["b.txt"] });
    expect(existsSync(join(folder, "secret.env"))).toBe(false);
  });

  test("probe B: a submodule's git data moves into the renewed copy, and a commit never pushed stays reachable after the old one is removed", async () => {
    const sub = tempDir();
    dirs.push(sub);
    git(sub, "init", "-q", "-b", "main");
    writeFileSync(join(sub, "s.txt"), "s\n"); git(sub, "add", "s.txt"); commit(sub, "s");
    const made = project();
    git(made.folder, "-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "lib");
    commit(made.folder, "add lib");
    const { root, admin, book } = oldCopy("conversation-sub1", made);
    git(root, "-c", "protocol.file.allow=always", "submodule", "update", "-q", "--init");
    expect(existsSync(join(admin, "modules", "lib"))).toBe(true);
    writeFileSync(join(root, "lib", "s.txt"), "unpushed\n");
    git(join(root, "lib"), "add", "s.txt"); commit(join(root, "lib"), "unpushed");
    const unpushed = git(join(root, "lib"), "rev-parse", "HEAD").trim();
    await start(book());
    await start(book());
    expect(existsSync(admin)).toBe(false);
    expect(git(join(root, "lib"), "cat-file", "-t", unpushed).trim()).toBe("commit");
    expect(git(join(root, "lib"), "status", "--porcelain")).toBe("");
    expect(realpathSync(git(join(root, "lib"), "rev-parse", "--absolute-git-dir").trim())).toBe(realpathSync(join(root, ".git", "modules", "lib")));
    expect(git(root, "ls-tree", "HEAD", "lib").split(/\s+/)[2]).toBe(unpushed);
  });

  test("probe B, with the copies reached through a link, as macOS reaches its temporary folders: the submodule's git data still moves and its pointer still holds", async () => {
    const linked = join(tempDir(), "linked");
    const real = tempDir();
    dirs.push(real);
    symlinkSync(real, linked);
    const sub = tempDir();
    dirs.push(sub);
    git(sub, "init", "-q", "-b", "main");
    writeFileSync(join(sub, "s.txt"), "s\n"); git(sub, "add", "s.txt"); commit(sub, "s");
    const made = project();
    git(made.folder, "-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "lib");
    commit(made.folder, "add lib");
    const { root, admin, book } = oldCopy("conversation-sub2", made, linked);
    git(root, "-c", "protocol.file.allow=always", "submodule", "update", "-q", "--init");
    expect(existsSync(join(admin, "modules", "lib"))).toBe(true);
    writeFileSync(join(root, "lib", "s.txt"), "unpushed\n");
    git(join(root, "lib"), "add", "s.txt"); commit(join(root, "lib"), "unpushed");
    const unpushed = git(join(root, "lib"), "rev-parse", "HEAD").trim();
    await start(book());
    await start(book());
    expect(existsSync(admin)).toBe(false);
    expect(git(join(root, "lib"), "cat-file", "-t", unpushed).trim()).toBe("commit");
    expect(git(join(root, "lib"), "status", "--porcelain")).toBe("");
    expect(realpathSync(git(join(root, "lib"), "rev-parse", "--absolute-git-dir").trim())).toBe(realpathSync(join(root, ".git", "modules", "lib")));
    expect(git(root, "ls-tree", "HEAD", "lib").split(/\s+/)[2]).toBe(unpushed);
  });

  test("probe C: a renewal cut off at any point is finished or undone at the next start, and there is always a .git", async () => {
    const { root, book } = oldCopy("conversation-cut1");
    writeFileSync(join(root, "a.txt"), "cut\n");
    mkdirSync(`${root}.renewing`); writeFileSync(join(`${root}.renewing`, "half"), "x");
    await start(book());
    expect(isOld(root)).toBe(false);
    expect(existsSync(`${root}.renewing`)).toBe(false);
    renameSync(root, `${root}.renewing`);
    await start(book());
    expect(isOld(root)).toBe(false);
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("cut\n");
    await start(book());
    expect(existsSync(`${root}.aside`)).toBe(false);
  });

  test("probe D: what was staged and a detached HEAD are kept, and a copy in the middle of a merge is left as it was, said once, and can still be discarded", async () => {
    const { root, book } = oldCopy("conversation-stg1");
    writeFileSync(join(root, "extra.txt"), "extra\n"); git(root, "add", "extra.txt"); commit(root, "extra");
    git(root, "checkout", "-q", "--detach", "HEAD");
    const detached = git(root, "rev-parse", "HEAD").trim();
    writeFileSync(join(root, "s.txt"), "staged\n"); git(root, "add", "s.txt");
    writeFileSync(join(root, "s.txt"), "working\n");
    await start(book());
    expect(git(root, "show", "HEAD~1:s.txt")).toBe("staged\n");
    expect(git(root, "rev-parse", "HEAD~2").trim()).toBe(detached);
    expect(readFileSync(join(root, "s.txt"), "utf8")).toBe("working\n");
    const busy = oldCopy("conversation-mrg1");
    writeFileSync(join(busy.admin, "MERGE_HEAD"), `${git(busy.folder, "rev-parse", "HEAD").trim()}\n`);
    const opened = busy.book();
    await start(opened);
    expect(isOld(busy.root)).toBe(true);
    expect(opened.leftAsItIs("conversation-mrg1")).toBe(`This conversation's copy is in the middle of a git merge or rebase. Finish it in ${busy.root} first.`);
    expect(opened.leftAsItIs("conversation-mrg1")).toBeUndefined();
    await opened.drop(busy.copy);
    expect(existsSync(busy.root)).toBe(false);
    expect(existsSync(busy.admin)).toBe(false);
    expect(git(busy.folder, "branch", "--list", busy.branch)).toBe("");
  });

  test("probe E: while another navvied renews the project's copies, this one waits for it (only so long), and nothing acts on the copy before", async () => {
    const { folder, root, book, copy } = oldCopy("conversation-two1");
    const common = realpathSync(join(folder, ".git")), held = systemLocks(common, `navvied-copy-renewal:${common}`, 0)!, top = pinRepository(folder)!;
    expect(await renewalDone(top, 0)).toBe(false);
    const opened = book(), failures: unknown[] = [], going = opened.renewWorktreeCopies((error) => failures.push(error));
    let dropped = false;
    const drop = opened.drop(copy).then(() => { dropped = true; });
    await new Promise((done) => setImmediate(done));
    expect(isOld(root)).toBe(true);
    expect(dropped).toBe(false);
    held.release();
    await going;
    expect(failures).toEqual([]);
    expect(isOld(`${root}.aside`)).toBe(true);
    await drop;
    expect(existsSync(root)).toBe(false);
    expect(existsSync(`${root}.aside`)).toBe(false);
  });

  test("a renewal whose last move is refused puts the old copy back at once, ignored folders and all", async () => {
    const { folder, root, book } = oldCopy("conversation-mov1");
    writeFileSync(join(root, ".gitignore"), "node_modules/\n");
    mkdirSync(join(root, "node_modules")); writeFileSync(join(root, "node_modules", "big.js"), "x");
    writeFileSync(join(root, "a.txt"), "mine\n");
    const refused: Moves = { rename: (from, to) => { if (from.endsWith(".renewing") && to === root) throw Object.assign(new Error("busy"), { code: "EBUSY" }); renameSync(from, to); } };
    const top = pinRepository(folder)!;
    await expect(renew({ conversation: "conversation-mov1", root, top, branch: book().of("conversation-mov1")!.branch }, refused)).rejects.toThrow("busy");
    expect(isOld(root)).toBe(true);
    expect(readFileSync(join(root, "node_modules", "big.js"), "utf8")).toBe("x");
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("mine\n");
    expect(existsSync(`${root}.renewing`)).toBe(false);
    expect(existsSync(`${root}.aside`)).toBe(false);
  });

  test("an ignored folder is moved into the renewed copy, never copied, and a copy in the middle of a merge is never merged", async () => {
    const { folder, root, book, copy } = oldCopy("conversation-ign1");
    writeFileSync(join(root, ".gitignore"), "node_modules/\n");
    mkdirSync(join(root, "node_modules")); writeFileSync(join(root, "node_modules", "big.js"), "x");
    const before = statSync(join(root, "node_modules", "big.js")).ino;
    await start(book());
    expect(statSync(join(root, "node_modules", "big.js")).ino).toBe(before);
    writeFileSync(join(root, "a.txt"), "<<<<<<< mine\n");
    writeFileSync(join(root, ".git", "MERGE_HEAD"), `${git(root, "rev-parse", "HEAD").trim()}\n`);
    expect(await book().merge(copy, "x")).toEqual({ state: "conflict", files: [], said: `This conversation's copy is in the middle of a git merge or rebase. Finish it in ${root} first.` });
    expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("one\n");
  });

  test("a file the project starts to ignore after the copy took it is not merged either", async () => {
    const { folder, book } = project();
    const copy = await book.make("conversation-late1", folder);
    if ("error" in copy) throw new Error(copy.error);
    writeFileSync(join(copy.path, "secret.env"), "KEY=1\n");
    writeFileSync(join(copy.path, "b.txt"), "b\n");
    git(copy.path, "add", "secret.env");
    commit(copy.path, "took it");
    writeFileSync(join(folder, ".git", "info", "exclude"), "secret.env\n");
    expect(await book.merge(copy, "y")).toEqual({ state: "merged", files: ["b.txt"] });
    expect(existsSync(join(folder, "secret.env"))).toBe(false);
  });

  test("a setting written without a value counts as true", async () => {
    const { folder } = project();
    writeFileSync(join(folder, ".git", "config"), `${readFileSync(join(folder, ".git", "config"), "utf8")}[filter "up"]\n\trequired\n`);
    expect(await projectWays(pinRepository(folder)!)).toContain("filter.up.required=true");
  });

  test("the project's own filters and line endings are used for the renewal's commit", async () => {
    const made = project();
    git(made.folder, "config", "filter.upper.clean", "tr a-z A-Z");
    git(made.folder, "config", "filter.upper.smudge", "cat");
    writeFileSync(join(made.folder, ".gitattributes"), "*.up filter=upper\n"); git(made.folder, "add", ".gitattributes"); commit(made.folder, "attrs");
    const { root, book } = oldCopy("conversation-flt1", made);
    writeFileSync(join(root, "x.up"), "quiet\n");
    await start(book());
    expect(git(root, "show", "HEAD:x.up")).toBe("QUIET\n");
    expect(readFileSync(join(root, "x.up"), "utf8")).toBe("quiet\n");
  });

  test("one with nothing changed is renewed too, and its merge changes nothing in the folder", async () => {
    const { folder, root, book, copy } = oldCopy("conversation-old3");
    const head = git(folder, "rev-parse", "HEAD").trim();
    await start(book());
    expect(isOld(root)).toBe(false);
    expect(git(root, "status", "--porcelain")).toBe("");
    expect(await book().merge(copy, "x")).toMatchObject({ state: "merged", files: [] });
    expect(git(folder, "diff", head, "--stat")).toBe("");
  });

  test("its branch turned into a pointer to the project's branch is removed without touching that branch", async () => {
    const { folder, branch, book, copy } = oldCopy("conversation-old2");
    const main = git(folder, "rev-parse", "main").trim();
    git(folder, "symbolic-ref", `refs/heads/${branch}`, "refs/heads/main");
    await start(book());
    await start(book());
    await book().drop(copy);
    expect(git(folder, "rev-parse", "main").trim()).toBe(main);
    expect(git(folder, "for-each-ref", "refs/navvied")).toBe("");
  });
});
