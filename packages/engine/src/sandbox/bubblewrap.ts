import type { Plan, Rebuilt, RebuiltEntry, Setting } from "./policy.ts";

function entryArgs(e: RebuiltEntry): string[] {
  if (e.as === "link") return ["--symlink", e.target, e.path];
  if (e.as === "empty") return ["--ro-bind", e.source, e.path];
  return [e.as === "rw" ? "--bind" : "--ro-bind", e.path, e.path];
}
const rebuiltArgs = (r: Rebuilt): string[] => ["--tmpfs", r.dir, ...r.entries.flatMap(entryArgs), "--remount-ro", r.dir];

export function bubblewrapArgs(plan: Plan, setting: Pick<Setting, "network">, o: { cwd: string; filter: boolean; dieWithParent: boolean; userns?: boolean }): string[] {
  return [
    ...(o.userns ? ["--userns", "6"] : []),
    "--ro-bind", "/", "/",
    "--dev", "/dev",
    ...(o.dieWithParent ? ["--die-with-parent"] : []),
    "--cap-drop", "ALL",
    ...(setting.network ? [] : ["--unshare-net"]),
    ...plan.writable.flatMap((w) => ["--bind", w, w]),
    ...plan.anchored.flatMap((a) => ["--bind", a, a]),
    ...plan.readOnly.flatMap((d) => ["--ro-bind", d, d]),
    ...plan.masked.flatMap((m) => ["--tmpfs", m]),
    ...plan.shown.flatMap((d) => ["--ro-bind", d, d]),
    ...plan.reopened.flatMap((w) => ["--bind", w, w]),
    ...plan.masked.flatMap((m) => ["--remount-ro", m]),
    ...plan.rebuilt.flatMap(rebuiltArgs),
    ...plan.hiddenDirs.flatMap((d) => ["--perms", "000", "--tmpfs", d]),
    ...plan.hiddenFiles.flatMap((f) => ["--ro-bind", "/dev/null", f]),
    ...(o.filter ? ["--seccomp", "3"] : []),
    "--chdir", o.cwd,
    "--",
  ];
}

export const GUARD = 'echo >&4; read -r _ <&5 || exit 125; exec 4<&- 5<&-; exec "$@"';
export const guarded = (argv: string[]): string[] => ["sh", "-c", GUARD, "sh", ...argv];

export const joinUserns = (file: string, argv: string[]): string[] => ["sh", "-c", 'exec 6<"$1" && shift && exec "$@"', "sh", file, ...argv];
