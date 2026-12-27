import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotSaved, withFileLock } from "../src/file-lock.ts";
import { lockedChange } from "../src/state-file.ts";
import { HOOK_MS, hook, removeTree } from "../../protocol/test/support/cleanup.ts";

const folder = mkdtempSync(join(tmpdir(), "navvied-file-lock-"));
const holders: Bun.Subprocess[] = [];
afterAll(hook("the file lock test removes what it made", async () => { for (const h of holders) h.kill("SIGKILL"); await removeTree(folder); }), HOOK_MS);

async function holderOf(path: string, env: Record<string, string | undefined> = process.env): Promise<Bun.Subprocess<"pipe", "pipe", "inherit">> {
  const script = join(folder, "holder.ts");
  writeFileSync(script, `import { withFileLock } from ${JSON.stringify(join(import.meta.dir, "..", "src", "file-lock.ts"))};\nimport { readSync, writeFileSync, writeSync } from "node:fs";\nwithFileLock(process.argv[2]!, () => { writeSync(1, "held"); readSync(0, new Uint8Array(1)); writeFileSync(process.argv[2]!, "written by the first holder"); });\n`);
  const holder = Bun.spawn([process.execPath, script, path], { stdin: "pipe", stdout: "pipe", stderr: "inherit", env });
  holders.push(holder);
  await holder.stdout.getReader().read();
  return holder;
}

describe("one change of a file at a time", () => {
  test("a holder that is alive is never robbed: the second change is refused, with words, and does not happen", async () => {
    const path = join(folder, "alive.json");
    const holder = await holderOf(path);
    let ran = false;
    expect(() => withFileLock(path, () => { ran = true; }, { waitMs: 200 })).toThrow("another navvied that is still running is saving there");
    expect(ran).toBe(false);
    holder.stdin.write("go"); await holder.stdin.end();
    expect(await holder.exited).toBe(0);
    expect(readFileSync(path, "utf8")).toBe("written by the first holder");
    expect(withFileLock(path, () => "next")).toBe("next");
  }, 30_000);

  test("a holder that was killed holds nothing: the next change needs no wait at all", async () => {
    const path = join(folder, "killed.json");
    const holder = await holderOf(path);
    holder.kill("SIGKILL");
    await holder.exited;
    expect(withFileLock(path, () => "taken", { waitMs: 0 })).toBe("taken");
  }, 30_000);

  test("a change inside a change of the same file fails at once, because the outer one would erase it; the lock is free afterwards", () => {
    const path = join(folder, "nested.json");
    let inner = false;
    expect(() => withFileLock(path, () => withFileLock(path, () => { inner = true; }))).toThrow("would be lost");
    expect(inner).toBe(false);
    expect(withFileLock(path, () => 1, { waitMs: 0 })).toBe(1);
  });

  test("a change that throws leaves the lock free, and two files do not wait for each other", () => {
    const path = join(folder, "throws.json");
    expect(() => withFileLock(path, () => { throw new Error("boom"); })).toThrow("boom");
    expect(withFileLock(path, () => withFileLock(join(folder, "other.json"), () => "both"), { waitMs: 0 })).toBe("both");
  });

  test("a program started with other variables shares the same lock, so no change of one is lost to the other", async () => {
    const path = join(folder, "other-start.json"), elsewhere = mkdtempSync(join(folder, "elsewhere-"));
    const holder = await holderOf(path, { PATH: process.env.PATH, HOME: elsewhere, XDG_STATE_HOME: elsewhere, XDG_CONFIG_HOME: elsewhere, LOCALAPPDATA: elsewhere, USERPROFILE: elsewhere, TMPDIR: elsewhere });
    expect(() => withFileLock(path, () => "second", { waitMs: 100 })).toThrow(NotSaved);
    holder.stdin.write("go"); await holder.stdin.end();
    expect(await holder.exited).toBe(0);
  }, 30_000);

  test("locking leaves nothing behind in the folder of the file", () => {
    const project = mkdtempSync(join(folder, "project-"));
    lockedChange(join(project, "NAVVIED.md"), () => undefined, { mode: "kept" });
    lockedChange(join(project, ".navvied", "memory.md"), () => undefined, { mode: "kept" });
    expect([readdirSync(project), readdirSync(join(project, ".navvied"))]).toEqual([[".navvied"], []]);
  });

  test.skipIf(process.platform === "win32")("whichever save comes first makes navvied's own folder closed to others, and a folder of the person's own files as the person's programs would", () => {
    const before = process.umask(0o002);
    try {
      const own = join(mkdtempSync(join(folder, "own-")), "state"), theirs = join(mkdtempSync(join(folder, "theirs-")), "notes");
      lockedChange(join(own, "config.json"), () => undefined);
      lockedChange(join(theirs, "NAVVIED.md"), () => undefined, { mode: "kept" });
      expect([statSync(own).mode & 0o777, statSync(theirs).mode & 0o777]).toEqual([0o700, 0o775]);
    } finally { process.umask(before); }
  });

  test("two files of one folder can be changed one inside the other, and another program is kept out until the outer one ends", () => {
    const outer = join(folder, "outer.json"), script = join(folder, "other.ts");
    writeFileSync(script, `import { withFileLock } from ${JSON.stringify(join(import.meta.dir, "..", "src", "file-lock.ts"))};\ntry { withFileLock(process.argv[2]!, () => undefined, { waitMs: 0 }); process.stdout.write("in"); } catch { process.stdout.write("kept out"); }\n`);
    const other = (): string => Bun.spawnSync([process.execPath, script, join(folder, "third.json")], { env: process.env }).stdout.toString();
    const seen: string[] = [];
    withFileLock(outer, () => {
      expect(withFileLock(join(folder, "inner.json"), () => "both", { waitMs: 0 })).toBe("both");
      seen.push(other());
    });
    seen.push(other());
    expect(seen).toEqual(["kept out", "in"]);
  }, 30_000);

  test.skipIf(process.platform === "win32")("a file is guarded by the lock of the folder it is named in, never by where the file itself leads, so a file that leads elsewhere still keeps other programs out of its folder", () => {
    const named = mkdtempSync(join(folder, "named-")), elsewhere = mkdtempSync(join(folder, "elsewhere-")), script = join(folder, "other.ts");
    writeFileSync(join(elsewhere, "real.json"), "{}");
    symlinkSync(join(elsewhere, "real.json"), join(named, "leads-elsewhere.json"));
    writeFileSync(script, `import { withFileLock } from ${JSON.stringify(join(import.meta.dir, "..", "src", "file-lock.ts"))};\ntry { withFileLock(process.argv[2]!, () => undefined, { waitMs: 0 }); process.stdout.write("in"); } catch { process.stdout.write("kept out"); }\n`);
    const other = (): string => Bun.spawnSync([process.execPath, script, join(named, "sibling.json")], { env: process.env }).stdout.toString();
    const seen = withFileLock(join(elsewhere, "held.json"), () => withFileLock(join(named, "leads-elsewhere.json"), other, { waitMs: 0 }));
    expect([seen, other()]).toEqual(["kept out", "in"]);
  }, 30_000);
});
