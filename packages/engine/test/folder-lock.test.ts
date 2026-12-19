import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, fstatSync, mkdirSync, mkdtempSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWindowsLocks, unixLock, type UnixCalls, type WindowsKernel } from "../src/folder-lock.ts";
import { HOOK_MS, hook, removeTree } from "../../protocol/test/support/cleanup.ts";

const dir = mkdtempSync(join(tmpdir(), "navvied-folder-lock-"));
const holders: Bun.Subprocess[] = [];
afterAll(hook("the folder lock test removes what it made", async () => { for (const h of holders) h.kill("SIGKILL"); await removeTree(dir); }), HOOK_MS);

const CANNOT_LOCK_A_FOLDER = { linux: 9, darwin: 45 } as Partial<Record<NodeJS.Platform, number>>;
const networkHome = (refusal = CANNOT_LOCK_A_FOLDER[process.platform]!) => (real: UnixCalls): UnixCalls => {
  let refused = false;
  return {
    flock: (file, operation) => { refused = fstatSync(file).isDirectory(); return refused ? -1 : real.flock(file, operation); },
    errno: () => (refused ? refusal : real.errno()),
  };
};
const ownState = (name: string) => join(mkdtempSync(join(dir, `${name}-`)), "navvied");

describe.skipIf(process.platform === "win32")("a file system that cannot lock a folder, as a network home does", () => {
  test("still saves: the lock is a file in the person's own private state folder, one holder at a time across programs, free when the holder ends, nothing left beside the saved file", async () => {
    const folder = mkdtempSync(join(dir, "network-")), state = ownState("one"), script = join(dir, "holder.ts");
    writeFileSync(script, `import { fstatSync } from "node:fs";\nimport { unixLock } from ${JSON.stringify(join(import.meta.dir, "..", "src", "folder-lock.ts"))};\nimport { readSync, writeSync } from "node:fs";\nlet refused = false;\nconst held = unixLock(process.argv[2]!, process.argv[2]!, 0, (real) => ({ flock: (f, o) => { refused = fstatSync(f).isDirectory(); return refused ? -1 : real.flock(f, o); }, errno: () => (refused ? ${CANNOT_LOCK_A_FOLDER[process.platform]} : real.errno()) }), () => process.argv[3]!);\nwriteSync(1, held ? "held" : "busy");\nreadSync(0, new Uint8Array(1));\n`);
    const holder = Bun.spawn([process.execPath, script, folder, state], { stdin: "pipe", stdout: "pipe", stderr: "inherit", env: process.env });
    holders.push(holder);
    expect(new TextDecoder().decode((await holder.stdout.getReader().read()).value)).toBe("held");
    expect(unixLock(folder, folder, 30, networkHome(), () => state)).toBeUndefined();
    holder.kill("SIGKILL");
    await holder.exited;
    const mine = unixLock(folder, folder, 0, networkHome(), () => state)!;
    expect(mine).toBeDefined();
    expect(unixLock(folder, folder, 0, networkHome(), () => state)).toBeUndefined();
    mine.release();
    unixLock(folder, folder, 0, networkHome(), () => state)!.release();
    expect(readdirSync(folder)).toEqual([]);
    expect(readdirSync(join(state, "locks"))).toHaveLength(1);
    expect([statSync(state).mode & 0o077, statSync(join(state, "locks")).mode & 0o077]).toEqual([0, 0]);
  }, 30_000);

  test("a state folder others could reach is closed to them before it holds a lock, and one that is not a folder of the person is refused", () => {
    const folder = mkdtempSync(join(dir, "reach-")), open = ownState("open");
    mkdirSync(open, { recursive: true });
    chmodSync(open, 0o777);
    unixLock(folder, folder, 0, networkHome(), () => open)!.release();
    expect(statSync(open).mode & 0o077).toBe(0);
    const pointed = ownState("pointed");
    mkdirSync(join(pointed, ".."), { recursive: true });
    symlinkSync(dir, pointed);
    expect(() => unixLock(folder, folder, 0, networkHome(), () => pointed)).toThrow("not a folder of your own");
  });

  test("a user the password file does not list gets the home the program was given, and that is said", () => {
    const home = mkdtempSync(join(dir, "home-")), script = join(dir, "unlisted.ts");
    writeFileSync(script, `import { fstatSync } from "node:fs";\nimport { unixLock } from ${JSON.stringify(join(import.meta.dir, "..", "src", "folder-lock.ts"))};\nprocess.getuid = () => 999999;\nlet refused = false;\ntry { unixLock(process.argv[2]!, process.argv[2]!, 0, (real) => ({ flock: (f, o) => { refused = fstatSync(f).isDirectory(); return refused ? -1 : real.flock(f, o); }, errno: () => (refused ? ${CANNOT_LOCK_A_FOLDER[process.platform]} : real.errno()) })); } catch (error) { console.log((error as Error).message); }\n`);
    const ran = Bun.spawnSync([process.execPath, script, home], { env: { ...process.env, HOME: home } });
    expect(ran.stderr.toString()).toContain("because /etc/passwd has no home for this user");
  });

  test("any other refusal is an error, never taken for another program saving", () => {
    expect(() => unixLock(dir, dir, 0, networkHome(13), () => ownState("other"))).toThrow("system error 13");
  });
});

describe("the system library of Windows", () => {
  test("is opened once however many saves there are", () => {
    let opened = 0;
    const kernel: WindowsKernel = { create: () => 7n, wait: () => 0, release: () => undefined, close: () => undefined, lastError: () => 0 };
    const lock = createWindowsLocks(() => { opened++; return kernel; });
    for (let i = 0; i < 3; i++) lock("C:\\folder", 0)!.release();
    expect(opened).toBe(1);
  });

  test("refuses a second hold of a name this program already holds, as every other system does", () => {
    const ownedByThisThread: WindowsKernel = { create: () => 7n, wait: () => 0, release: () => undefined, close: () => undefined, lastError: () => 0 };
    const lock = createWindowsLocks(() => ownedByThisThread);
    const first = lock("C:\\folder", 0)!;
    expect(lock("C:\\folder", 0)).toBeUndefined();
    const other = lock("C:\\other", 0);
    expect(other).toBeDefined();
    other!.release();
    first.release();
    const again = lock("C:\\folder", 0);
    expect(again).toBeDefined();
    again!.release();
  });
});
