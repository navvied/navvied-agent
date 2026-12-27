import type { Plan, Rebuilt, Setting } from "./policy.ts";

const rw = (r: Rebuilt): string[] => r.entries.filter((e) => e.as === "rw").map((e) => e.path);
const fixed = (r: Rebuilt): string[] => r.entries.filter((e) => e.as !== "rw").map((e) => e.path);
const text = (path: string): string => `"${path.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

export function seatbeltProfile(plan: Plan, setting: Pick<Setting, "network">): string {
  const spellings = (p: string): string[] => (/^\/(tmp|var|etc)(\/|$)/.test(p) ? [p, `/private${p}`] : p.startsWith("/private/") ? [p, p.slice(8)] : [p]);
  const subpaths = (list: readonly string[]): string => list.flatMap(spellings).map((p) => `(subpath ${text(p)})`).join(" ");
  const files = plan.hiddenFiles.flatMap(spellings).map((p) => `(literal ${text(p)})`).join(" ");
  const hidden = [subpaths(plan.hiddenDirs), files].filter(Boolean).join(" ");
  return [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    `(allow file-write* ${subpaths(plan.writable)} (literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper") (literal "/dev/ptmx") (regex #"^/dev/(tty|ttys[0-9]+|pty[a-z0-9]+)$"))`,
    ...(plan.readOnly.length ? [`(deny file-write* ${subpaths(plan.readOnly)})`] : []),
    ...(plan.anchored.length ? [`(deny file-write* ${plan.anchored.flatMap(spellings).map((p) => `(literal ${text(p)})`).join(" ")})`] : []),
    ...(plan.masked.length ? [`(deny file-read* ${subpaths(plan.masked)})`, `(deny file-write* ${subpaths(plan.masked)})`] : []),
    ...(plan.shown.length ? [`(allow file-read* ${subpaths(plan.shown)})`] : []),
    ...(plan.reopened.length ? [`(allow file-read* ${subpaths(plan.reopened)})`, `(allow file-write* ${subpaths(plan.reopened)})`] : []),
    ...plan.rebuilt.flatMap((r) => [`(deny file-write* ${subpaths([r.dir])})`, ...rw(r).map((p) => `(allow file-write* ${subpaths([p])})`), ...fixed(r).map((p) => `(deny file-write* ${subpaths([p])})`)]),
    ...(plan.guarded.length ? [`(deny file-write* ${plan.guarded.flatMap(spellings).map((p) => `(literal ${text(p)})`).join(" ")})`] : []),
    ...(hidden ? [`(deny file-read* ${hidden})`, `(deny file-write* ${hidden})`] : []),
    ...(setting.network ? [] : ["(deny network*)", '(allow network-bind (local ip "localhost:*"))', '(allow network-inbound (local ip "localhost:*"))', '(allow network-outbound (remote ip "localhost:*"))']),
  ].join("\n");
}
