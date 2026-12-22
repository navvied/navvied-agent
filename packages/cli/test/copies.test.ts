import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gitEnv } from "../../engine/src/git-env.ts";
import { CopyBook, projectOf } from "../src/copies.ts";
import { remove, tempDir } from "./helpers.ts";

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
  test("is a worktree on a branch of its own, kept by the book, and a merge brings its work into the folder", async () => {
    const { folder, book } = project();
    const copy = await book.make("conversation-1", folder);
    if ("error" in copy) throw new Error(copy.error);
    expect(copy.branch).toBe("navvied/conversa");
    writeFileSync(join(copy.path, "b.txt"), "from the copy\n");
    expect(new CopyBook(join(dirname(copy.path), "..", "copies.json"), "").of("conversation-1")?.path).toBe(copy.path);
    const merged = await book.merge(copy, "Add b");
    expect(merged).toEqual({ state: "merged", files: ["b.txt"] });
    expect(readFileSync(join(folder, "b.txt"), "utf8")).toBe("from the copy\n");
    expect(existsSync(copy.path)).toBe(false);
    expect(git(folder, "branch", "--list", "navvied/*")).toBe("");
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
