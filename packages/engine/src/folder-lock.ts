import { createHash } from "node:crypto";
import { chmodSync, closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { STATE_WORDS } from "./state-words.ts";
import { wideText } from "./wide-text.ts";

export interface FolderLock { release(): void }

const EXCLUSIVE_WITHOUT_WAITING = 2 | 4;
const UNLOCK = 8;
const WOULD_BLOCK: Partial<Record<NodeJS.Platform, number>> = { linux: 11, darwin: 35 };
const C_LIBRARIES: Partial<Record<NodeJS.Platform, readonly string[]>> = {
  linux: ["libc.so.6", `libc.musl-${process.arch === "arm64" ? "aarch64" : "x86_64"}.so.1`],
  darwin: ["libSystem.B.dylib"],
};
const ERRNO_FUNCTION: Partial<Record<NodeJS.Platform, string>> = { linux: "__errno_location", darwin: "__error" };
const LOOK_AGAIN_MS = 5;
const WINDOWS_GOT_IT: ReadonlySet<number> = new Set([0x0, 0x80]);
const WINDOWS_TIMED_OUT = 0x102;

const pause = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

export interface UnixCalls { flock(file: number, operation: number): number; errno(): number }

const THE_FILE_SYSTEM_CANNOT_LOCK_A_FOLDER: Partial<Record<NodeJS.Platform, ReadonlySet<number>>> = { linux: new Set([9, 22, 37, 95]), darwin: new Set([9, 22, 45, 77, 102]) };
const OWNER_ONLY_FOLDER = 0o700;
const OWNER_ONLY_FILE = 0o600;
const OPEN_TO_OTHERS = 0o077;
const HOME_FIELD = 5;
const USER_ID_FIELD = 2;

let unix: UnixCalls | undefined;

function systemUnixCalls(): UnixCalls {
  if (unix) return unix;
  const { dlopen, FFIType, read } = require("bun:ffi") as typeof import("bun:ffi");
  const errnoName = ERRNO_FUNCTION[process.platform] ?? "__errno_location";
  let failure: unknown;
  for (const library of C_LIBRARIES[process.platform] ?? []) {
    try {
      const symbols = dlopen(library, { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 }, [errnoName]: { args: [], returns: FFIType.ptr } }).symbols as unknown as Record<string, (...args: number[]) => number>;
      unix = { flock: (file, operation) => symbols.flock!(file, operation), errno: () => read.i32(symbols[errnoName]!() as never, 0) };
      return unix;
    } catch (error) { failure = error; }
  }
  throw failure instanceof Error ? failure : new Error("this system has no lock navvied knows");
}

function waiting(attempt: () => FolderLock | undefined, waitMs: number): FolderLock | undefined {
  const deadline = performance.now() + waitMs;
  for (;;) {
    const held = attempt();
    if (held || performance.now() >= deadline) return held;
    pause(LOOK_AGAIN_MS);
  }
}

let ownHome: string | undefined;

function homeInThePasswordFile(): { home: string } | { why: string } {
  let entries: string;
  try { entries = readFileSync("/etc/passwd", "utf8"); } catch (error) { return { why: `/etc/passwd could not be read (${(error as NodeJS.ErrnoException).code})` }; }
  const mine = String(process.getuid?.());
  const home = entries.split("\n").map((entry) => entry.split(":")).find((fields) => fields[USER_ID_FIELD] === mine)?.[HOME_FIELD];
  return home ? { home } : { why: "/etc/passwd has no home for this user" };
}

function homeOfThisUser(): string {
  if (ownHome) return ownHome;
  const found = homeInThePasswordFile();
  if ("why" in found) process.emitWarning(STATE_WORDS.homeFromProgram(found.why));
  return (ownHome = "home" in found ? found.home : homedir());
}

const ownStateFolder = (): string => join(homeOfThisUser(), ".local", "state", "navvied");

function madePrivate(folder: string): string {
  mkdirSync(folder, { recursive: true, mode: OWNER_ONLY_FOLDER });
  const found = lstatSync(folder);
  if (!found.isDirectory() || found.uid !== process.getuid?.()) throw new Error("the folder navvied keeps its locks in is not a folder of your own");
  if (found.mode & OPEN_TO_OTHERS) chmodSync(folder, OWNER_ONLY_FOLDER);
  return folder;
}

const lockFileIn = (state: string, name: string): string =>
  join(madePrivate(join(madePrivate(state), "locks")), `${createHash("sha256").update(name).digest("hex")}.lock`);

type Attempt = { held: FolderLock } | { refused: number };

function flocked(opened: number, calls: UnixCalls): Attempt {
  if (calls.flock(opened, EXCLUSIVE_WITHOUT_WAITING) !== 0) return { refused: calls.errno() };
  return { held: { release: () => { calls.flock(opened, UNLOCK); closeSync(opened); } } };
}

function waitedFor(opened: number, calls: UnixCalls, waitMs: number, otherWay?: () => FolderLock | undefined): FolderLock | undefined {
  let kept = false;
  try {
    return waiting(() => {
      const attempt = flocked(opened, calls);
      if ("held" in attempt) { kept = true; return attempt.held; }
      if (attempt.refused === WOULD_BLOCK[process.platform]) return undefined;
      if (!otherWay || !THE_FILE_SYSTEM_CANNOT_LOCK_A_FOLDER[process.platform]?.has(attempt.refused)) throw new Error(`system error ${attempt.refused}`);
      return otherWay();
    }, waitMs);
  } finally {
    if (!kept) closeSync(opened);
  }
}

export function unixLock(folder: string, name: string, waitMs: number, through: (real: UnixCalls) => UnixCalls = (real) => real, state: () => string = ownStateFolder): FolderLock | undefined {
  const calls = through(systemUnixCalls());
  const inOwnState = (): FolderLock | undefined => waitedFor(openSync(lockFileIn(state(), name), constants.O_RDWR | constants.O_CREAT, OWNER_ONLY_FILE), calls, 0);
  return waitedFor(openSync(folder, "r"), calls, waitMs, inOwnState);
}

export interface WindowsKernel {
  create(name: Uint16Array): bigint;
  wait(mutex: bigint, ms: number): number;
  release(mutex: bigint): void;
  close(mutex: bigint): void;
  lastError(): number;
}

function windowsKernel(): WindowsKernel {
  const { dlopen, FFIType, ptr } = require("bun:ffi") as typeof import("bun:ffi");
  const { u32, i32, u64, ptr: pointer } = FFIType;
  const k = dlopen("kernel32.dll", {
    CreateMutexW: { args: [pointer, i32, pointer], returns: u64 },
    WaitForSingleObject: { args: [u64, u32], returns: u32 },
    ReleaseMutex: { args: [u64], returns: i32 },
    CloseHandle: { args: [u64], returns: i32 },
    GetLastError: { args: [], returns: u32 },
  }).symbols;
  return {
    create: (name) => BigInt(k.CreateMutexW(null, 0, ptr(name))),
    wait: (mutex, ms) => Number(k.WaitForSingleObject(mutex, ms)),
    release: (mutex) => { k.ReleaseMutex(mutex); },
    close: (mutex) => { k.CloseHandle(mutex); },
    lastError: () => Number(k.GetLastError()),
  };
}

export function createWindowsLocks(load: () => WindowsKernel): (name: string, waitMs: number) => FolderLock | undefined {
  let opened: WindowsKernel | undefined;
  const held = new Set<string>();
  return (name, waitMs) => {
    if (held.has(name)) return undefined;
    const kernel = (opened ??= load());
    const mutex = kernel.create(wideText(`Global\\navvied-save-${createHash("sha256").update(name).digest("hex")}`));
    if (!mutex) throw new Error(`Windows error ${kernel.lastError()}`);
    const got = kernel.wait(mutex, waitMs);
    if (WINDOWS_GOT_IT.has(got)) {
      held.add(name);
      return { release: () => { held.delete(name); kernel.release(mutex); kernel.close(mutex); } };
    }
    const refused = kernel.lastError();
    kernel.close(mutex);
    if (got === WINDOWS_TIMED_OUT) return undefined;
    throw new Error(`Windows error ${refused}`);
  };
}

const windowsLock = createWindowsLocks(windowsKernel);

export const systemLocks = (folder: string, name: string, waitMs: number): FolderLock | undefined =>
  (process.platform === "win32" ? windowsLock(name, waitMs) : unixLock(folder, name, waitMs));
