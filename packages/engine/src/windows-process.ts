const QUERY_LIMITED = 0x1000;

export interface WindowsProcesses { times(pid: number): { started: bigint; ended: bigint } | undefined }

let system: WindowsProcesses | undefined;

export function windowsProcesses(): WindowsProcesses {
  if (system) return system;
  const { dlopen, FFIType, ptr } = require("bun:ffi") as typeof import("bun:ffi");
  const { u32, i32, u64, ptr: pointer } = FFIType;
  const kernel = dlopen("kernel32.dll", {
    OpenProcess: { args: [u32, i32, u32], returns: u64 },
    GetProcessTimes: { args: [u64, pointer, pointer, pointer, pointer], returns: i32 },
    CloseHandle: { args: [u64], returns: i32 },
  }).symbols;
  system = {
    times: (pid) => {
      const handle = BigInt(kernel.OpenProcess(QUERY_LIMITED, 0, pid));
      if (!handle) return undefined;
      const [started, ended, inKernel, inProgram] = Array.from({ length: 4 }, () => new BigUint64Array(1)) as [BigUint64Array, BigUint64Array, BigUint64Array, BigUint64Array];
      try { return kernel.GetProcessTimes(handle, ptr(started), ptr(ended), ptr(inKernel), ptr(inProgram)) ? { started: started[0]!, ended: ended[0]! } : undefined; } finally { kernel.CloseHandle(handle); }
    },
  };
  return system;
}

export function windowsStart(pid: number, processes: () => WindowsProcesses = windowsProcesses): string | undefined {
  const times = processes().times(pid);
  return times && !times.ended ? String(times.started) : undefined;
}
