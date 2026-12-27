import { closeSync, writeSync } from "node:fs";
import type { ChildProcess } from "node:child_process";
import type { Readable, Writable } from "node:stream";

export interface Hand { guarded: boolean; filter?: Uint8Array }

const FILTER_FD = 3;
const GUARD_FDS = [4, 5] as const;

export const handStdio = <T extends readonly unknown[]>(base: T, hand?: Hand): T =>
  (hand?.filter || hand?.guarded ? [...base, hand.filter ? "pipe" : "ignore", ...(hand.guarded ? ["pipe", "pipe"] : [])] : base) as unknown as T;

export function release(ready: Readable, go: Writable): void {
  let sent = false;
  const finish = (): void => { ready.destroy(); go.destroy(); };
  go.on("error", () => {});
  ready.on("error", () => {});
  ready.once("data", () => { sent = true; go.end("go\n", finish); });
  ready.once("close", () => { if (!sent) finish(); });
}

export function handChild(child: ChildProcess, hand?: Hand): void {
  const fds = child.stdio as unknown as (Readable & Writable)[];
  if (hand?.filter) { const pipe = fds[FILTER_FD]!; pipe.on("error", () => pipe.destroy()); pipe.end(Buffer.from(hand.filter)); }
  if (hand?.guarded) release(fds[GUARD_FDS[0]]!, fds[GUARD_FDS[1]]!);
}

async function answerGuard(ready: number, go: number): Promise<void> {
  const reader = Bun.file(ready).stream().getReader();
  try {
    if (!(await reader.read()).done) writeSync(go, "go\n");
  } finally {
    await reader.cancel();
  }
}

const closeOwned = (fd: number): void => { try { closeSync(fd); } catch { return; } };

export function handFds(fds: readonly unknown[], hand?: Hand): void {
  if (hand?.filter) { const fd = fds[FILTER_FD] as number; try { writeSync(fd, hand.filter); } catch { closeOwned(fd); return; } closeOwned(fd); }
  if (hand?.guarded) releaseFds([fds[GUARD_FDS[0]] as number, fds[GUARD_FDS[1]] as number]);
}

export function releaseFds([ready, go]: [number, number]): void {
  void answerGuard(ready, go)
    .catch(() => undefined)
    .finally(() => { closeOwned(ready); closeOwned(go); });
}
