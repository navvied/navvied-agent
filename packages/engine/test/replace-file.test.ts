import { afterAll, describe, expect, test } from "bun:test";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOOK_MS, hook, removeTree } from "../../protocol/test/support/cleanup.ts";
import { flushFolder, renameInformation, replaceFile, windowsFiles, type FolderCalls, type WindowsFiles } from "../src/replace-file.ts";
import { writeAtomically } from "../src/state-file.ts";

const dir = mkdtempSync(join(tmpdir(), "navvied-replace-"));
afterAll(hook("replace-file removes what it made", async () => { await removeTree(dir); }), HOOK_MS);

describe("what Windows is told when a file is replaced", () => {
  test("replace an existing file, as POSIX does it, and the whole destination with its length in bytes", () => {
    const given = renameInformation("C:\\a\\s.json");
    const view = new DataView(given.buffer);
    expect([view.getUint32(0, true), view.getBigUint64(8, true), view.getUint32(16, true)]).toEqual([3, 0n, 22]);
    expect(String.fromCharCode(...Array.from({ length: 11 }, (_, i) => view.getUint16(20 + i * 2, true)))).toBe("C:\\a\\s.json");
    expect(view.getUint16(20 + 22, true)).toBe(0);
    expect(given.length).toBe(44);
  });

  const windows = (refuses?: number) => {
    const calls: string[] = [];
    const system: WindowsFiles = { openToRename: () => { calls.push("open"); return 7n; }, moveInto: () => { calls.push("rename"); return refuses === undefined; }, close: () => { calls.push("close"); }, lastError: () => refuses ?? 0 };
    return { calls, system: () => system };
  };

  test("the handle is closed whatever happens, and a refusal is an error that changes nothing: no second try", () => {
    const fine = windows();
    replaceFile(join(dir, "from"), join(dir, "to"), "win32", fine.system);
    expect(fine.calls).toEqual(["open", "rename", "close"]);
    const refused = windows(5);
    expect(() => replaceFile(join(dir, "from"), join(dir, "to"), "win32", refused.system)).toThrow("Windows error 5");
    expect(refused.calls).toEqual(["open", "rename", "close"]);
  });

  test("a file system that does not know this call gets the plain rename", () => {
    const from = join(dir, "plain-from"), to = join(dir, "plain-to");
    writeFileSync(from, "new");
    replaceFile(from, to, "win32", windows(87).system);
    expect([existsSync(from), readFileSync(to, "utf8")]).toEqual([false, "new"]);
  });
});

describe("the folder is flushed after the rename, where the system allows it", () => {
  const recorder = (fails?: string) => {
    const calls: string[] = [];
    const given: FolderCalls = { open: (path) => { calls.push(`open ${path}`); return 9; }, flush: (file) => { calls.push(`flush ${file}`); if (fails) throw Object.assign(new Error(fails), { code: fails }); }, close: (file) => { calls.push(`close ${file}`); } };
    return { calls, given };
  };

  test("opened, flushed and closed; a file system that cannot flush a folder is accepted, a real failure is not", () => {
    const fine = recorder();
    flushFolder("/f", "linux", fine.given);
    expect(fine.calls).toEqual(["open /f", "flush 9", "close 9"]);
    expect(() => flushFolder("/f", "linux", recorder("EINVAL").given)).not.toThrow();
    const broken = recorder("EIO");
    expect(() => flushFolder("/f", "linux", broken.given)).toThrow("EIO");
    expect(broken.calls.at(-1)).toBe("close 9");
    const none = recorder();
    flushFolder("C:\\f", "win32", none.given);
    expect(none.calls).toEqual([]);
  });
});

describe.skipIf(process.platform !== "win32")("saving while another program has the file open, on a real Windows", () => {
  test("the replace that keeps open readers is the one that did the work, not the plain rename behind it", () => {
    const from = join(dir, "posix-from"), to = join(dir, "posix-to");
    writeFileSync(from, "new");
    writeFileSync(to, "old");
    const answers: string[] = [];
    const real = windowsFiles();
    replaceFile(from, to, "win32", () => ({ ...real, moveInto: (handle, information) => { const moved = real.moveInto(handle, information); answers.push(moved ? "moved" : `Windows error ${real.lastError()}`); return moved; } }));
    expect(answers).toEqual(["moved"]);
    expect(readFileSync(to, "utf8")).toBe("new");
  });

  test("a destination longer than 260 characters is replaced", () => {
    const deep = join(dir, "d".repeat(120), "e".repeat(120)), file = join(deep, `${"f".repeat(40)}.json`);
    mkdirSync(deep, { recursive: true });
    writeAtomically(file, "one");
    writeAtomically(file, "two");
    expect([file.length > 260, readFileSync(file, "utf8")]).toEqual([true, "two"]);
  });

  test("a reader of ours in this program: the save succeeds, and the reader still reads the old text whole", () => {
    const file = join(dir, "held-here.json");
    writeAtomically(file, "old text");
    const reader = openSync(file, "r");
    try {
      writeAtomically(file, "new text");
      const seen = new Uint8Array(32);
      expect(new TextDecoder().decode(seen.subarray(0, readSync(reader, seen, 0, seen.length, 0)))).toBe("old text");
    } finally { closeSync(reader); }
    expect(readFileSync(file, "utf8")).toBe("new text");
  });

  test("a reader of ours in another program that holds it open the whole time", async () => {
    const file = join(dir, "held-there.json"), script = join(dir, "hold.js");
    writeAtomically(file, "old text");
    writeFileSync(script, `const { openSync, readSync, writeSync } = require("node:fs"); openSync(process.argv[2], "r"); writeSync(1, "held"); readSync(0, new Uint8Array(1));`);
    const holder = Bun.spawn([process.execPath, script, file], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
    try {
      await holder.stdout.getReader().read();
      writeAtomically(file, "new text");
      expect(readFileSync(file, "utf8")).toBe("new text");
    } finally { holder.stdin.write("x"); await holder.stdin.end(); await holder.exited; }
  }, 30_000);
});
