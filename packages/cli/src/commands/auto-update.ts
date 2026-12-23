import { writeAtomically } from "@navvied/engine";
import { existsSync, readFileSync } from "node:fs";
import { detectMachine, isInstalledProgram, releaseBase, updateProgram, type Machine } from "./update.ts";
import { VERSION } from "../help.ts";

const MIN_GAP = 5 * 60 * 1000;

export interface AutoUpdateOptions {
  env: Record<string, string | undefined>;
  fetch: typeof fetch;
  exe: string;
  stamp: string;
  enabled?: boolean;
  now?: () => number;
  machine?: Machine;
}

export async function autoUpdate(o: AutoUpdateOptions): Promise<"updated" | "current" | "skipped"> {
  if (o.enabled === false || o.env.NAVVIED_NO_UPDATE || !isInstalledProgram(o.exe)) return "skipped";
  const now = (o.now ?? Date.now)();
  const last = existsSync(o.stamp) ? Number(readFileSync(o.stamp, "utf8")) : 0;
  if (Number.isFinite(last) && now - last < MIN_GAP) return "skipped";
  try {
    writeAtomically(o.stamp, String(now), { durable: false });
    return await updateProgram({ ...(o.machine ?? detectMachine()), base: releaseBase(o.env), exe: o.exe, fetch: o.fetch, current: VERSION });
  } catch { return "skipped"; }
}
