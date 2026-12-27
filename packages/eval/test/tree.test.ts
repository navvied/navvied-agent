import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { restoreTree, treeOf } from "../src/tree.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";
import { KEEPS_MODE_BITS } from "../../protocol/test/support/platform.ts";

const dirs: string[] = [];
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), "navvied-tree-")); dirs.push(d); return d; };
afterAll(hook("tree removes what it made", async () => removeTrees(dirs)), HOOK_MS);

describe("a project put back as it was", () => {
  test.skipIf(!KEEPS_MODE_BITS)("an entry that cannot be read while the tree is taken, as a lock file git removes, is passed over and the rest is taken", () => {
    const root = temp();
    writeFileSync(join(root, "kept.txt"), "kept");
    writeFileSync(join(root, "locked"), "x");
    chmodSync(join(root, "locked"), 0o000);
    try {
      const tree = treeOf(root);
      expect([...tree.files.keys()]).toEqual(["kept.txt"]);
    } finally { chmodSync(join(root, "locked"), 0o600); }
  });
  test("new files go, changed ones come back, and only what is kept stays", () => {
    const root = temp();
    mkdirSync(join(root, "docs"));
    writeFileSync(join(root, "docs", "a.txt"), "a");
    const was = treeOf(root);
    writeFileSync(join(root, "docs", "a.txt"), "changed");
    writeFileSync(join(root, "NAVVIED.md"), "fact");
    mkdirSync(join(root, ".navvied"));
    writeFileSync(join(root, ".navvied", "memory.md"), "kept");
    restoreTree(root, was, (path) => path === ".navvied/memory.md");
    expect(readFileSync(join(root, "docs", "a.txt"), "utf8")).toBe("a");
    expect(existsSync(join(root, "NAVVIED.md"))).toBe(false);
    expect(readFileSync(join(root, ".navvied", "memory.md"), "utf8")).toBe("kept");
  });
  test.skipIf(process.platform === "win32")("a link planted to a place outside, at a folder or at a file, is removed and never written through", () => {
    const root = temp(), outside = temp();
    mkdirSync(join(root, "docs"));
    writeFileSync(join(root, "docs", "a.txt"), "a");
    writeFileSync(join(root, "b.txt"), "b");
    writeFileSync(join(outside, "b.txt"), "outside");
    const was = treeOf(root);
    rmSync(join(root, "docs"), { recursive: true });
    symlinkSync(outside, join(root, "docs"));
    rmSync(join(root, "b.txt"));
    symlinkSync(join(outside, "b.txt"), join(root, "b.txt"));
    restoreTree(root, was, () => false);
    expect(readdirSync(outside).sort(), "nothing was written outside").toEqual(["b.txt"]);
    expect(readFileSync(join(outside, "b.txt"), "utf8")).toBe("outside");
    expect(lstatSync(join(root, "docs")).isDirectory()).toBe(true);
    expect(readFileSync(join(root, "docs", "a.txt"), "utf8")).toBe("a");
    expect(lstatSync(join(root, "b.txt")).isFile()).toBe(true);
    expect(readFileSync(join(root, "b.txt"), "utf8")).toBe("b");
  });
});
