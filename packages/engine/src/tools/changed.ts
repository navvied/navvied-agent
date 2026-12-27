import { patchPaths } from "./apply-patch.ts";
import { isAbsolute, join, relative, resolve } from "node:path";
import { projectRootOf } from "../instructions.ts";
import { programName, shellView, type Flat } from "../shell-scan.ts";

export const FILE_WRITERS: ReadonlySet<string> = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit", "apply_patch", "Speak", "MakeImage", "MakeVideo"]);
export const EDIT_LIKE: ReadonlySet<string> = new Set(["MultiEdit", "NotebookEdit", "apply_patch"]);

export function changedPaths(tool: string, args: Record<string, unknown>): string[] {
  if (tool === "apply_patch") return patchPaths(args.patch);
  return FILE_WRITERS.has(tool) && typeof args.file_path === "string" ? [args.file_path] : [];
}

const TEXT_KEYS = ["content", "old_string", "new_string", "new_source", "patch"];

export function mapText(args: Record<string, unknown>, f: (text: string) => string): Record<string, unknown> {
  const edit = (v: unknown): unknown => (typeof v === "object" && v !== null && !Array.isArray(v) ? mapText(v as Record<string, unknown>, f) : v);
  return Object.fromEntries(Object.entries(args).map(([k, v]) => [k, TEXT_KEYS.includes(k) && typeof v === "string" ? f(v) : k === "edits" && Array.isArray(v) ? v.map(edit) : v]));
}

export function textOf(args: Record<string, unknown>): string {
  const parts: string[] = [];
  mapText(args, (t) => { parts.push(t); return t; });
  return parts.join("\n");
}

export const READERS: ReadonlySet<string> = new Set(["Read", "Glob", "Grep", "Transcribe", "LookAt", "Watch"]);
const ONE_FILE: ReadonlySet<string> = new Set(["Read", "Transcribe", "LookAt", "Watch"]);
export function readPaths(tool: string, args: Record<string, unknown>): string[] {
  const where = ONE_FILE.has(tool) ? args.file_path : args.path ?? ".";
  return READERS.has(tool) && typeof where === "string" ? [where] : [];
}

const SHELL_READERS = /^(cat|head|tail|nl|less|more|bat|wc|sed|awk|grep|egrep|fgrep|rg|ag)$/;
const PATTERN_FIRST = /^(sed|awk|grep|egrep|fgrep|rg|ag)$/;
const TAKES_VALUE: Readonly<Record<string, ReadonlySet<string>>> = {
  head: new Set(["-n", "-c"]), tail: new Set(["-n", "-c"]),
  sed: new Set(["-e", "-f", "--expression", "--file"]), awk: new Set(["-f", "-v", "-F", "--file"]),
  grep: new Set(["-e", "-f", "-A", "-B", "-C", "-m", "--regexp", "--file"]), rg: new Set(["-e", "-f", "-t", "-T", "-g", "-A", "-B", "-C", "-m", "--regexp", "--file", "--type", "--glob"]),
};
const PATTERN_GIVEN = /^(-e|-f|--regexp|--expression|--file)$/;
const FILE_GIVEN = /^(-f|--file)$/;
const NOT_A_PATH = /^\d+$|[$`*?{}]/;

export interface Where { cwd: string; home: string }

function shellReads(c: Flat): string[] {
  const head = programName(c.words[0] ?? ""), valued = TAKES_VALUE[head === "egrep" || head === "fgrep" ? "grep" : head] ?? new Set<string>();
  if (!SHELL_READERS.test(head)) return [];
  const operands: string[] = [], given: string[] = [];
  let patternGiven = false;
  for (let i = 1; i < c.words.length; i++) {
    const word = c.words[i]!;
    if (valued.has(word)) { patternGiven ||= PATTERN_GIVEN.test(word); if (FILE_GIVEN.test(word) && !c.dyn[i + 1]) given.push(c.words[i + 1] ?? ""); i++; }
    else if (!word.startsWith("-")) operands.push(c.dyn[i] ? "" : word);
  }
  const files = PATTERN_FIRST.test(head) && !patternGiven ? operands.slice(1) : operands;
  return [...given, ...files, ...c.redirects.filter((r) => r.op === "<").map((r) => r.target)].filter((p) => p && !NOT_A_PATH.test(p));
}

const homeExpanded = (path: string, home: string): string => (path === "~" || path.startsWith("~/") ? join(home, path.slice(1)) : path);

function commandReadPaths(command: string, where: Where): string[] {
  const root = projectRootOf(where.cwd, where.home);
  let dir = resolve(where.cwd);
  const paths: string[] = [];
  for (const c of shellView(command).cmds) {
    if (programName(c.words[0] ?? "") === "cd") { dir = resolve(dir, homeExpanded(c.words[1] ?? where.home, where.home)); continue; }
    paths.push(...shellReads(c).map((p) => resolve(dir, homeExpanded(p, where.home))));
  }
  return paths.filter((p) => { const inside = relative(root, p); return !inside.startsWith("..") && !isAbsolute(inside); });
}

export function touchedPaths(tool: string, args: Record<string, unknown>, where?: Where): string[] {
  return [...changedPaths(tool, args), ...readPaths(tool, args), ...(tool === "Bash" && where && typeof args.command === "string" ? commandReadPaths(args.command, where) : [])];
}
