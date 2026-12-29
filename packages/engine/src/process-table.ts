import { readdirSync } from "node:fs";
import { spawnSync } from "./process-start.ts";
import { killTree, statOf, usesProcessGroups, type Stat } from "./platform.ts";

export interface Process extends Stat { pid: number }

const MAC_FIELDS = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+([\d:.-]+)\s+(\S.*\S)\s*$/;
const ENDED = "ZXx";

function macCpuMs(text: string): number {
  const [clock = "0", days] = text.split("-").reverse();
  return (clock.split(":").reduce((sum, part) => sum * 60 + Number(part), 0) + Number(days ?? 0) * 86_400) * 1000;
}

export function readMacTable(text: string): Process[] {
  return text.split("\n").flatMap((line) => {
    const f = MAC_FIELDS.exec(line);
    return f ? [{ pid: Number(f[1]), parent: Number(f[2]), group: Number(f[3]), memory: Number(f[4]) * 1024, cpuMs: macCpuMs(f[5]!), start: f[6]!, state: "" }] : [];
  });
}

export function processTable(platform: NodeJS.Platform = process.platform): Process[] {
  try {
    if (platform === "linux") return readdirSync("/proc").flatMap((name) => {
      const pid = Number(name);
      if (!Number.isInteger(pid)) return [];
      try { const stat = statOf(pid); return ENDED.includes(stat.state) ? [] : [{ pid, ...stat }]; } catch { return []; }
    });
    if (platform === "darwin") return readMacTable(spawnSync("ps", ["-axo", "pid=,ppid=,pgid=,rss=,time=,lstart="], { encoding: "utf8" }).stdout);
  } catch { return []; }
  return [];
}

export function familyOf(pid: number, table: readonly Process[] = processTable()): Process[] {
  const family = new Map(table.filter((p) => p.pid === pid || p.group === pid).map((p) => [p.pid, p]));
  for (let before = -1; before !== family.size;) {
    before = family.size;
    for (const p of table) if (!family.has(p.pid) && family.has(p.parent)) family.set(p.pid, p);
  }
  family.delete(process.pid);
  return [...family.values()];
}

interface Started { pid?: number | undefined; kill(signal?: NodeJS.Signals): unknown }

function signalFamily(pid: number, signal: NodeJS.Signals, known: readonly Process[]): Process[] {
  const table = processTable(), same = new Map(table.map((p) => [p.pid, p.start]));
  const members = new Map([...known.filter((p) => same.get(p.pid) === p.start), ...familyOf(pid, table)].map((p) => [p.pid, p]));
  if (!table.length || [...members.values()].some((p) => p.group === pid)) try { process.kill(-pid, signal); } catch { }
  for (const p of members.values()) if (p.group !== pid) try { process.kill(p.pid, signal); } catch { }
  return [...members.values()];
}

export function askFamilyToQuit(child: Started): Process[] {
  return child.pid === undefined || !usesProcessGroups() ? [] : signalFamily(child.pid, "SIGTERM", []);
}

export function killFamily(child: Started, known: readonly Process[] = []): void {
  if (child.pid === undefined || !usesProcessGroups()) return killTree(child as Parameters<typeof killTree>[0]);
  signalFamily(child.pid, "SIGKILL", known);
}

export function useOf(pid: number | undefined): { processes: number; cpuMs: number; memory: number } | undefined {
  const family = pid === undefined ? [] : familyOf(pid);
  if (!family.length) return undefined;
  return { processes: family.length, cpuMs: family.reduce((sum, p) => sum + p.cpuMs, 0), memory: family.reduce((sum, p) => sum + p.memory, 0) };
}
