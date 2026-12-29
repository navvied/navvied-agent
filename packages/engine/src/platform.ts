import { windowsStart } from "./windows-process.ts";
import type { ChildProcess } from "node:child_process";
import { spawnSync } from "./process-start.ts";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { win32 } from "node:path";

export type Which = (command: string) => string | null;
const defaultWhich: Which = (command) => Bun.which(command, { PATH: process.env.PATH ?? "" });

export interface Shell { name: "bash" | "sh" | "PowerShell" | "cmd"; argv: (command: string) => string[] }

const isWslDoor = (path: string): boolean => /[\\/](windows[\\/]system32|windowsapps)[\\/]/i.test(path);

const powershellScript = (command: string): string => `${/^\s*["']/.test(command) ? "& " : ""}${command}\nif ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }`;

function gitBash(which: Which, env: NodeJS.ProcessEnv, exists: (path: string) => boolean): string | undefined {
  const git = which("git");
  const roots = [git && win32.dirname(win32.dirname(git)), git && win32.dirname(win32.dirname(win32.dirname(git))), env.ProgramFiles && win32.join(env.ProgramFiles, "Git"), env.ProgramW6432 && win32.join(env.ProgramW6432, "Git"), env["ProgramFiles(x86)"] && win32.join(env["ProgramFiles(x86)"], "Git"), env.LOCALAPPDATA && win32.join(env.LOCALAPPDATA, "Programs", "Git")];
  for (const root of roots) {
    const bash = root ? win32.join(root, "bin", "bash.exe") : undefined;
    if (bash && exists(bash)) return bash;
  }
  return undefined;
}

export function shellFor(platform: NodeJS.Platform = process.platform, which: Which = defaultWhich, env: NodeJS.ProcessEnv = process.env, exists: (path: string) => boolean = existsSync): Shell {
  if (platform !== "win32") return which("bash") ? { name: "bash", argv: (c) => ["bash", "-c", c] } : { name: "sh", argv: (c) => ["sh", "-c", c] };
  const found = which("bash");
  const bash = found && !isWslDoor(found) ? found : gitBash(which, env, exists);
  if (bash) return { name: "bash", argv: (c) => [bash, "-c", c] };
  const ps = which("pwsh") ?? which("powershell");
  if (ps) return { name: "PowerShell", argv: (c) => [ps, "-NoProfile", "-NonInteractive", "-Command", powershellScript(c)] };
  return { name: "cmd", argv: (c) => ["cmd.exe", "/d", "/s", "/c", c] };
}

export function launch(argv: string[], platform: NodeJS.Platform = process.platform, which: Which = defaultWhich): string[] {
  const [program, ...args] = argv;
  if (platform !== "win32" || !program) return argv;
  const found = which(program);
  if (!found || !/\.(cmd|bat)$/i.test(found)) return found ? [found, ...args] : argv;
  const unsafe = args.find((a) => /["%\r\n]/.test(a));
  if (unsafe !== undefined) throw new Error(`${win32.basename(found)} is a batch file, and Windows would read the quotes, percent signs or line breaks in ${JSON.stringify(unsafe.slice(0, 40))} as its own. Install the program as an .exe, or avoid them.`);
  return ["cmd.exe", "/d", "/s", "/c", `"${[found, ...args].map((a) => `"${a}"`).join(" ")}"`];
}

export const usesProcessGroups = (platform: NodeJS.Platform = process.platform): boolean => platform !== "win32";

export function groupAlive(pid: number | undefined, platform: NodeJS.Platform = process.platform): boolean {
  if (pid === undefined || !usesProcessGroups(platform)) return false;
  try { process.kill(-pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
}

export function killTree(child: Pick<ChildProcess, "pid" | "kill">, platform: NodeJS.Platform = process.platform): void {
  const pid = child.pid;
  try {
    if (platform === "win32") { if (pid) spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" }); else child.kill(); }
    else if (pid) process.kill(-pid, "SIGKILL");
  } catch {
    try { child.kill("SIGKILL"); } catch { }
  }
}

export interface Stat { state: string; parent: number; group: number; start: string; cpuMs: number; memory: number }

const TICK_MS = 10;
const PAGE_SIZE_ENTRY = 6n;
const USUAL_PAGE = 4_096;

let page: number | undefined;

function pageBytes(): number {
  if (page) return page;
  try {
    const raw = readFileSync("/proc/self/auxv"), entries = new BigUint64Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
    for (let i = 0; i + 1 < entries.length; i += 2) if (entries[i] === PAGE_SIZE_ENTRY) page = Number(entries[i + 1]);
  } catch { }
  return page ??= USUAL_PAGE;
}

export function statOf(pid: number): Stat {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8"), f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return { state: f[0]!, parent: Number(f[1]), group: Number(f[2]), start: f[19]!, cpuMs: (Number(f[11]) + Number(f[12])) * TICK_MS, memory: Number(f[21]) * pageBytes() };
}

function running(pid: number): ReturnType<typeof statOf> | undefined {
  try { const s = statOf(pid); return "ZXx".includes(s.state) ? undefined : s; } catch { return undefined; }
}

const startedWith = (pid: number, entry: string): boolean => {
  try { return readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(entry); } catch { return false; }
};

export function endAll(child: Pick<ChildProcess, "pid" | "kill">, mark: string, waitMs = 2000, platform: NodeJS.Platform = process.platform): number[] {
  const leader = child.pid;
  if (platform !== "linux" || leader === undefined) { killTree(child, platform); return []; }
  const members = new Map<number, string>();
  const find = (): number[] => readdirSync("/proc").flatMap((name) => {
    const pid = Number(name);
    const now = Number.isInteger(pid) && pid !== process.pid ? running(pid) : undefined;
    if (!now || !(members.get(pid) === now.start || now.group === leader || startedWith(pid, mark))) return [];
    members.set(pid, now.start);
    return [pid];
  });
  find();
  killTree(child, platform);
  const until = Date.now() + waitMs, pause = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    const left = find();
    if (!left.length || Date.now() >= until) return left;
    for (const pid of left) { try { process.kill(pid, "SIGKILL"); } catch { } }
    Atomics.wait(pause, 0, 0, 2);
  }
}

export function processStart(pid: number, platform: NodeJS.Platform = process.platform): string | undefined {
  try {
    if (platform === "linux") return statOf(pid).start;
    if (platform === "win32") return windowsStart(pid);
    if (platform === "darwin") { const r = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" }); return r.status === 0 ? r.stdout.trim() || undefined : undefined; }
  } catch { }
  return undefined;
}

const quoted = (word: string): string => `'${word.replace(/'/g, `'\\''`)}'`;

export function inTerminal(argv: string[], platform: NodeJS.Platform = process.platform, which: Which = defaultWhich): string[] | undefined {
  if (!which("script")) return undefined;
  if (platform === "linux") return ["script", "-qefc", argv.map(quoted).join(" "), "/dev/null"];
  if (platform === "darwin") return ["sh", "-c", MAC_TERMINAL, "sh", ...argv];
  return undefined;
}

const MAC_TERMINAL = '{ cat 0<&3 3<&- 2>/dev/null & } 3<&0 | script -q /dev/null "$@"';
