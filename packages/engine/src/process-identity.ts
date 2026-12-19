import { processStart } from "./platform.ts";

export interface ProcessIdentity { pid: number; start: string }

let own: string | undefined;

export function thisProcess(): ProcessIdentity {
  return { pid: process.pid, start: (own ??= processStart(process.pid) ?? "") };
}

export const isThisProcess = (who: ProcessIdentity): boolean => who.pid === process.pid && who.start === thisProcess().start;

export function isStillRunning(who: ProcessIdentity): boolean {
  try { process.kill(who.pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EPERM") return false; }
  return who.start === "" || processStart(who.pid) === who.start;
}
