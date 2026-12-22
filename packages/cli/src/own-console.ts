export interface ConsoleCalls { window(): bigint; allocate(): boolean; visible(window: bigint): boolean }

function windowsConsole(): ConsoleCalls {
  const { dlopen, FFIType } = require("bun:ffi") as typeof import("bun:ffi");
  const kernel = dlopen("kernel32.dll", { GetConsoleWindow: { args: [], returns: FFIType.u64 }, AllocConsole: { args: [], returns: FFIType.i32 } }).symbols;
  const user = dlopen("user32.dll", { IsWindowVisible: { args: [FFIType.u64], returns: FFIType.i32 } }).symbols;
  return { window: () => BigInt(kernel.GetConsoleWindow()), allocate: () => kernel.AllocConsole() !== 0, visible: (window) => user.IsWindowVisible(window) !== 0 };
}

export type OwnConsole = "had one" | "made hidden" | "made visible" | "not made" | "not needed here";

export function giveTheEngineAConsole(platform: NodeJS.Platform = process.platform, calls: () => ConsoleCalls = windowsConsole): OwnConsole {
  if (platform !== "win32") return "not needed here";
  const c = calls();
  if (c.window() !== 0n) return "had one";
  if (!c.allocate()) return "not made";
  const window = c.window();
  return window !== 0n && c.visible(window) ? "made visible" : "made hidden";
}
