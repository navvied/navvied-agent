import { closeSync, fsyncSync, openSync, renameSync } from "node:fs";
import { toNamespacedPath, win32 } from "node:path";
import { NotSaved } from "./file-lock.ts";
import { wideText } from "./wide-text.ts";

const DELETE_ACCESS = 0x00010000;
const SYNCHRONIZE_ACCESS = 0x00100000;
const SHARE_READ_WRITE_DELETE = 0x7;
const OPEN_EXISTING = 3;
const ATTRIBUTE_NORMAL = 0x80;
const NO_HANDLE = 0xffffffffffffffffn;
const FILE_RENAME_INFORMATION_EX = 22;
const REPLACE_IF_EXISTS = 0x1;
const POSIX_SEMANTICS = 0x2;
const NAME_LENGTH_AT = 16;
const NAME_AT = 20;
const FILE_SYSTEM_WITHOUT_THIS_CALL = new Set([1, 50, 87]);
const FOLDER_CANNOT_BE_FLUSHED_HERE = new Set(["EINVAL", "ENOTSUP", "EPERM", "EBADF", "EISDIR"]);

export function renameInformation(destination: string): Uint8Array {
  const bytes = new Uint8Array(NAME_AT + (destination.length + 1) * 2);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, REPLACE_IF_EXISTS | POSIX_SEMANTICS, true);
  view.setUint32(NAME_LENGTH_AT, destination.length * 2, true);
  for (let i = 0; i < destination.length; i++) view.setUint16(NAME_AT + i * 2, destination.charCodeAt(i), true);
  return bytes;
}

export interface WindowsFiles { openToRename(path: string): bigint; moveInto(handle: bigint, information: Uint8Array): boolean; close(handle: bigint): void; lastError(): number }

let kernel: WindowsFiles | undefined;

export function windowsFiles(): WindowsFiles {
  if (kernel) return kernel;
  const { dlopen, FFIType, ptr } = require("bun:ffi") as typeof import("bun:ffi");
  const { u32, i32, u64, ptr: pointer } = FFIType;
  const k = dlopen("kernel32.dll", {
    CreateFileW: { args: [pointer, u32, u32, pointer, u32, u32, u64], returns: u64 },
    SetFileInformationByHandle: { args: [u64, i32, pointer, u32], returns: i32 },
    CloseHandle: { args: [u64], returns: i32 },
    GetLastError: { args: [], returns: u32 },
  }).symbols;
  kernel = {
    openToRename: (path) => BigInt(k.CreateFileW(ptr(wideText(path)), DELETE_ACCESS | SYNCHRONIZE_ACCESS, SHARE_READ_WRITE_DELETE, null, OPEN_EXISTING, ATTRIBUTE_NORMAL, 0n)),
    moveInto: (handle, information) => k.SetFileInformationByHandle(handle, FILE_RENAME_INFORMATION_EX, ptr(information), information.length) !== 0,
    close: (handle) => { k.CloseHandle(handle); },
    lastError: () => Number(k.GetLastError()),
  };
  return kernel;
}

export function replaceFile(from: string, to: string, platform: NodeJS.Platform = process.platform, system: () => WindowsFiles = windowsFiles): void {
  if (platform !== "win32") { renameSync(from, to); return; }
  const files = system();
  const handle = files.openToRename(toNamespacedPath(from));
  if (handle === NO_HANDLE) throw new NotSaved(to, `the new copy could not be opened (Windows error ${files.lastError()}). Nothing was changed.`);
  let refused: number | undefined;
  try { if (!files.moveInto(handle, renameInformation(win32.toNamespacedPath(win32.resolve(to))))) refused = files.lastError(); } finally { files.close(handle); }
  if (refused === undefined) return;
  if (!FILE_SYSTEM_WITHOUT_THIS_CALL.has(refused)) throw new NotSaved(to, `it could not be replaced (Windows error ${refused}). Nothing was changed.`);
  renameSync(from, to);
}

export interface FolderCalls { open(path: string, flags: "r"): number; flush(file: number): void; close(file: number): void }

const THIS_SYSTEM: FolderCalls = { open: openSync, flush: fsyncSync, close: closeSync };

export function flushFolder(folder: string, platform: NodeJS.Platform = process.platform, calls: FolderCalls = THIS_SYSTEM): void {
  if (platform === "win32") return;
  try {
    const opened = calls.open(folder, "r");
    try { calls.flush(opened); } finally { calls.close(opened); }
  } catch (e) {
    if (!FOLDER_CANNOT_BE_FLUSHED_HERE.has((e as NodeJS.ErrnoException).code ?? "")) throw e;
  }
}
